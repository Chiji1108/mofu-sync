package dev.mofusync

import java.io.IOException
import java.time.Instant
import java.time.format.DateTimeFormatter
import java.time.format.DateTimeParseException
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import kotlin.random.Random
import kotlin.time.Duration
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.*
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.json.*
import mofu.v1.Sync as V1
import okhttp3.*
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody.Companion.toRequestBody
import okio.Buffer
import okio.ByteString
import okio.ByteString.Companion.toByteString

internal fun HttpUrl.isMofuEndpoint() =
    username.isEmpty() &&
        password.isEmpty() &&
        fragment == null &&
        (isHttps || host in setOf("localhost", "127.0.0.1", "::1"))

enum class SyncStatus {
    IDLE,
    SYNCING,
    SYNCED,
    OFFLINE,
    NOT_SIGNED_IN,
    ACCESS_DENIED,
    ENDED,
    INCOMPATIBLE,
    LOCAL_CONFLICT,
}

class SyncException(val status: SyncStatus) : IOException("Sync stopped ($status)")

/**
 * Inspect an unexpected HTTP status without logging credentials, the actor URL or a response body.
 */
class SyncHttpException
internal constructor(
    val code: Int,
    val requestID: String?,
    val contentType: String?,
    val retryAfter: String?,
) :
    IOException(
        "Sync returned HTTP $code" +
            listOfNotNull(contentType, requestID).joinToString(" ", prefix = " ").trimEnd()
    ) {
    internal constructor(
        response: Response
    ) : this(
        response.code,
        response.header("CF-Ray")?.takeIf { it.matches(Regex("[a-fA-F0-9]{12,24}-[A-Z]{3}")) },
        response.body.contentType()?.let { "${it.type}/${it.subtype}" },
        response.header("Retry-After"),
    )
}

/** Retry-After in seconds or HTTP date format, limited to the portable timer range. */
internal fun retryDelay(header: String?, now: Long = System.currentTimeMillis()): Long {
    val value = header?.trim()?.takeIf { it.isNotEmpty() } ?: return 0
    val max = Int.MAX_VALUE.toLong()
    if (value.all { it in '0'..'9' }) {
        val seconds = value.toLongOrNull() ?: return max
        return if (seconds > max / 1000) max else seconds * 1000
    }
    return try {
        val date = Instant.from(DateTimeFormatter.RFC_1123_DATE_TIME.parse(value))
        (date.toEpochMilli() - now).coerceIn(0L, max)
    } catch (_: DateTimeParseException) {
        0L
    }
}

/** Keep one client per account. The credential is read afresh on every request. */
class MofuClient(
    internal val database: MofuDatabase,
    server: String,
    http: OkHttpClient = OkHttpClient(),
    private val token: suspend () -> String?,
) {
    private val base = server.toHttpUrl()
    private val transport =
        http.newBuilder().followRedirects(false).callTimeout(120, TimeUnit.SECONDS).build()
    private val actors = ConcurrentHashMap<String, SyncedActor>()

    init {
        require(!database.storage.shared) { "Only the main app connection syncs" }
        require(base.isMofuEndpoint() && base.query == null) {
            "Use an HTTPS sync route without credentials, query or fragment"
        }
    }

    fun actor(kind: MofuActor, id: String): SyncedActor {
        requireActorID(id)
        val projection =
            requireNotNull(database.storage.definitions[kind.name]) {
                "Unknown sync actor " + kind.name
            }
        val url = base.newBuilder().addPathSegment(kind.name).addPathSegment(id).build()
        return actors.computeIfAbsent("${kind.name}/$id") {
            SyncedActor(id, it, database, projection, url, transport, token)
        }
    }
}

class SyncedActor
internal constructor(
    val id: String,
    internal val name: String,
    internal val db: MofuDatabase,
    internal val projection: Projection,
    private val endpoint: HttpUrl,
    private val http: OkHttpClient,
    private val token: suspend () -> String?,
) {
    internal val lock = Mutex()
    private val state = MutableStateFlow(SyncStatus.IDLE)
    val status = state.asStateFlow()

    suspend fun pending() = db.access { pending(name) }

    fun watchPending() = db.changes().map { pending() }.distinctUntilChanged()

    suspend fun removeFromDevice(discardChanges: Boolean = false) = lock.withLock {
        db.access(changed = true) { remove(name, discardChanges) }
        state.value = SyncStatus.IDLE
    }

    /**
     * Pull a snapshot or a delta, and wait for writes pending at entry.
     * Retry a transient HTTP failure once by default. Use zero to fail immediately.
     */
    suspend fun sync(retries: Int = 1) {
        perform(null, retries)
    }

    suspend fun waitForPendingWrites() {
        if (!pending().isEmpty) sync()
    }

    /**
     * A lifecycle-bound coroutine. WebSockets only signal a refresh. Commits, retries and polling
     * continue using ordinary HTTPS.
     */
    suspend fun hold(pollEvery: Duration = 30.seconds, realtime: Boolean = false) =
        follow(pollEvery, realtime, null)

    private data class Policy(val interval: Duration, val realtime: Boolean)

    private class Hold {
        val wake = Channel<Unit>(Channel.CONFLATED)
        val readers = mutableMapOf<Any, Partition?>()
        lateinit var task: Deferred<Unit>
    }

    private val holds = mutableMapOf<Policy, Hold>()

    // Same actor and policy share one poller. Its lifetime belongs to all
    // readers together, so closing the first screen leaves the others live.
    internal suspend fun follow(interval: Duration, realtime: Boolean, page: Partition?) {
        require(interval.isPositive())
        currentCoroutineContext().ensureActive()
        val caller = Any()
        val policy = Policy(interval, realtime)
        val hold =
            synchronized(holds) {
                val existing = holds[policy]?.takeUnless { it.task.isCompleted }
                if (existing == null) {
                    val fresh = Hold()
                    fresh.readers[caller] = page
                    fresh.task =
                        CoroutineScope(Dispatchers.Default).async {
                            refresh(policy, fresh)
                        }
                    holds[policy] = fresh
                    fresh
                } else {
                    if (page != null && existing.readers.values.none { it?.key == page.key }) {
                        existing.wake.trySend(Unit)
                    }
                    existing.readers[caller] = page
                    existing
                }
            }
        try {
            hold.task.await()
        } finally {
            synchronized(holds) {
                hold.readers.remove(caller)
                if (hold.readers.isEmpty()) {
                    if (holds[policy] === hold) holds.remove(policy)
                    hold.task.cancel()
                }
            }
        }
    }

    private suspend fun refresh(policy: Policy, hold: Hold) = coroutineScope {
        val wake = hold.wake
        val writes = launch { watchPending().collect { if (!it.isEmpty) wake.trySend(Unit) } }
        val channel = if (policy.realtime) launch { notifications(wake) } else null
        var backoff = 1000L
        try {
            while (isActive) {
                try {
                    sync(retries = 0)
                    val pages =
                        synchronized(holds) {
                            hold.readers.values.filterNotNull().distinctBy { it.key }
                        }
                    for (page in pages) page.loadNewest()
                    backoff = 1000L
                    withTimeoutOrNull(policy.interval) { wake.receive() }
                } catch (error: Exception) {
                    ensureActive()
                    if (error is SyncException || (error !is IOException && error !is OutOfStep))
                        throw error
                    val server = retryDelay((error as? SyncHttpException)?.retryAfter)
                    delay(maxOf(server, Random.nextLong(250L, backoff)))
                    backoff = minOf(backoff * 2, 30_000L)
                }
            }
        } finally {
            writes.cancel()
            channel?.cancel()
        }
    }

    private suspend fun notifications(wake: Channel<Unit>) {
        val account = db.access { run("SELECT account FROM mofu_client").single().text("account") }
        val bytes =
            hello(
                    buildJsonObject {
                        put("client", UUID.randomUUID().toString())
                        put("account", account)
                    },
                    projection,
                )
                .toByteArray()
                .toByteString()
        val url = endpoint.newBuilder().query("notify").build()
        val socketClient = http.newBuilder().pingInterval(30, TimeUnit.SECONDS).build()
        var delayMs = 1000L
        while (currentCoroutineContext().isActive) {
            val closed = CompletableDeferred<Unit>()
            val ready = CompletableDeferred<Unit>()
            try {
                val credential = token()?.takeIf { it.isNotEmpty() } ?: return
                val request =
                    Request.Builder().url(url).header("Authorization", "Bearer $credential").build()
                val socket =
                    socketClient.newWebSocket(
                        request,
                        object : WebSocketListener() {
                            override fun onOpen(webSocket: WebSocket, response: Response) {
                                if (!webSocket.send(bytes)) closed.complete(Unit)
                            }

                            override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
                                // A welcome closes the handshake race. On refusal let
                                // the HTTP request surface the reason to the app.
                                wake.trySend(Unit)
                                if (!ready.complete(Unit)) closed.complete(Unit)
                            }

                            override fun onMessage(webSocket: WebSocket, text: String) {
                                if (text == "changed") wake.trySend(Unit)
                            }

                            override fun onClosing(
                                webSocket: WebSocket,
                                code: Int,
                                reason: String,
                            ) {
                                closed.complete(Unit)
                            }

                            override fun onFailure(
                                webSocket: WebSocket,
                                t: Throwable,
                                response: Response?,
                            ) {
                                closed.complete(Unit)
                            }
                        },
                    )
                try {
                    closed.await()
                    if (ready.isCompleted) delayMs = 1000L
                } finally {
                    socket.cancel()
                }
            } catch (e: Exception) {
                currentCoroutineContext().ensureActive()
            }
            delay(Random.nextLong(250L, delayMs))
            delayMs = minOf(delayMs * 2, 30_000L)
        }
    }

    internal suspend fun perform(ask: V1.Ask?, retries: Int = 1): V1.Page? = lock.withLock {
        require(retries >= 0) { "Expected a nonnegative retry count." }
        state.value = SyncStatus.SYNCING
        try {
            val page = exchange(ask, retries)
            state.value = SyncStatus.SYNCED
            page
        } catch (e: Throwable) {
            state.value =
                when (e) {
                    is SyncException -> e.status
                    is CancellationException -> SyncStatus.IDLE
                    else -> SyncStatus.OFFLINE
                }
            if (e is OutOfStep)
                db.access { run("UPDATE mofu_actors SET cursor=NULL WHERE name=?", listOf(name)) }
            throw e
        }
    }

    private suspend fun exchange(ask: V1.Ask?, retries: Int): V1.Page? {
        var attempt = 0
        while (true) {
            try {
                // The last POST may have committed. Pull first and rebuild any
                // remaining commands from the durable queue with fresh credentials.
                return exchange(ask)
            } catch (failure: SyncHttpException) {
                if (attempt >= retries || failure.retryAfter != null) throw failure
                when (failure.code) {
                    408, 500, 502, 503, 504, in 520..524 -> {
                        val cap = minOf(30_000L, 500L shl minOf(attempt, 6))
                        attempt++
                        delay(Random.nextLong(cap / 2, cap + 1))
                    }
                    else -> throw failure
                }
            }
        }
    }

    private suspend fun exchange(ask: V1.Ask?): V1.Page? {
        val work = pending()
        // Every ask carries a hello. Let it pull the delta as well
        // unless this call needs to send pending writes first.
        if (ask == null || !work.isEmpty) visit(null)
        if (!work.isEmpty) {
            val through = work.last
            registerFiles()
            while (
                db.access { run(script("still-pending"), listOf(name, through)).isNotEmpty() }
            ) {
                val batch = db.access { batch(name) } ?: throw OutOfStep()
                if (registerFiles(onlyNew = true)) continue
                visit(push(batch, projection))
            }
        }
        var page: V1.Page? = null
        if (ask != null) {
            val command = V1.FromDevice.newBuilder().setAsk(ask).build()
            do {
                page = visit(command).page
            } while (page == null)
        }
        if (!work.isEmpty) sendFiles()
        return page
    }

    internal suspend fun <T> request(
        method: String,
        path: String? = null,
        body: RequestBody? = null,
        read: suspend (Response) -> T,
    ): T =
        withContext(Dispatchers.IO) {
            val url =
                if (path == null) endpoint
                else
                    endpoint
                        .newBuilder()
                        .addPathSegment("attachments")
                        .addPathSegments(path)
                        .build()
            val credential =
                token()?.takeIf { it.isNotEmpty() } ?: throw SyncException(SyncStatus.NOT_SIGNED_IN)
            val request =
                Request.Builder()
                    .url(url)
                    .header("Authorization", "Bearer $credential")
                    .method(method, body)
                    .build()
            val call = http.newCall(request)
            // Close a blocking read as soon as the parent scope is cancelled.
            val closer =
                launch(start = CoroutineStart.UNDISPATCHED) {
                    try {
                        awaitCancellation()
                    } finally {
                        call.cancel()
                    }
                }
            try {
                call.execute().use { response ->
                    when (response.code) {
                        401 -> throw SyncException(SyncStatus.NOT_SIGNED_IN)
                        403 -> throw SyncException(SyncStatus.ACCESS_DENIED)
                        else -> read(response)
                    }
                }
            } finally {
                closer.cancel()
            }
        }

    internal data class Visit(val page: V1.Page?, val attached: V1.Attached?)

    internal suspend fun visit(command: V1.FromDevice?): Visit =
        withContext(Dispatchers.IO) {
            val known = db.access { hello(name) }
            val buffer = Buffer()
            fun frame(message: V1.FromDevice) {
                require(message.serializedSize in 1..MAX_FRAME) { "Sync message is too large" }
                buffer.writeInt(message.serializedSize).write(message.toByteArray())
            }
            frame(hello(known, projection))
            if (command != null) frame(command)
            request("POST", body = buffer.readByteArray().toRequestBody(EXCHANGE.toMediaType())) {
                response ->
                if (response.code != 200) throw SyncHttpException(response)
                if (response.body.contentType()?.let { "${it.type}/${it.subtype}" } != EXCHANGE) {
                    throw IOException("Unexpected sync content type")
                }
                val source = response.body.source()
                var welcome: V1.Welcome? = null
                var caughtUp = false
                var more = false
                var page: V1.Page? = null
                var attached: V1.Attached? = null
                while (!source.exhausted()) {
                    ensureActive()
                    val size = source.readInt()
                    if (size !in 1..MAX_FRAME) throw IOException("Invalid sync message size")
                    val message = V1.FromActor.parseFrom(source.readByteArray(size.toLong()))
                    when (message.messageCase) {
                        V1.FromActor.MessageCase.REFUSED ->
                            throw SyncException(
                                when (message.refused.reason) {
                                    V1.Refused.Reason.REASON_UNAUTHENTICATED ->
                                        SyncStatus.NOT_SIGNED_IN
                                    V1.Refused.Reason.REASON_ENDED -> SyncStatus.ENDED
                                    else -> SyncStatus.ACCESS_DENIED
                                }
                            )
                        V1.FromActor.MessageCase.INCOMPATIBLE ->
                            throw SyncException(SyncStatus.INCOMPATIBLE)
                        V1.FromActor.MessageCase.WELCOME -> {
                            if (welcome != null) throw IOException("Duplicate welcome")
                            if (message.welcome.lastBatch > known.long("lastBatch")) {
                                db.access(changed = true) { restore() }
                                throw OutOfStep()
                            }
                            welcome = message.welcome
                        }
                        V1.FromActor.MessageCase.CHANGES -> {
                            val changes = message.changes
                            val info =
                                changes.info(welcome ?: throw IOException("Expected welcome"))
                            val mode = if (changes.hasAfter()) "changes" else "full"
                            more = changes.more
                            caughtUp = caughtUp || changes.caughtUp
                            val rows =
                                JsonArray(changes.changesList.map { it.json(changes.namesList) })
                            db.access(changed = !more) { receive(name, mode, info, rows, more) }
                        }
                        V1.FromActor.MessageCase.PAGE -> {
                            val ask = command?.takeIf { it.hasAsk() }?.ask
                            if (
                                !caughtUp ||
                                    more ||
                                    ask == null ||
                                    ask.request != message.page.request ||
                                    page != null
                            ) {
                                throw IOException("Unexpected page")
                            }
                            val result = message.page
                            val rows = JsonArray(result.rowsList.map { it.json(result.namesList) })
                            db.access(changed = true) {
                                receive(name, "page", result.info(ask.table), rows)
                            }
                            page = result
                        }
                        V1.FromActor.MessageCase.ATTACHED -> {
                            if (
                                !caughtUp ||
                                    more ||
                                    command?.hasAttach() != true ||
                                    command.attach.id != message.attached.id ||
                                    attached != null
                            ) {
                                throw IOException("Unexpected attachment answer")
                            }
                            attached = message.attached
                        }
                        else -> throw IOException("Unexpected sync message")
                    }
                }
                if (welcome == null || !caughtUp || more)
                    throw IOException("Incomplete sync response")
                Visit(page, attached)
            }
        }
}
