package dev.mofusync

import java.io.IOException
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference
import kotlinx.coroutines.*
import kotlinx.coroutines.selects.select
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.json.*
import okhttp3.CookieJar
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody

/**
 * Pass a single SyncToken to MofuClient for all actors of an account. Only the issuer receives the
 * application's session credential.
 */
class SyncToken(
    endpoint: String,
    private val identity: String,
    http: OkHttpClient = OkHttpClient(),
    private val session: suspend () -> String?,
) : suspend () -> String? {
    private val url = endpoint.toHttpUrl()
    private val client =
        http
            .newBuilder()
            .followRedirects(false)
            .cookieJar(CookieJar.NO_COOKIES)
            .callTimeout(30, TimeUnit.SECONDS)
            .build()

    private class Lease(val token: String, val started: Long, val wall: Long, val refresh: Long) {
        fun fresh() =
            TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - started) < refresh &&
                System.currentTimeMillis() - wall < refresh
    }

    private class Generation {
        val lock = Mutex()
        val ended = CompletableDeferred<Unit>()
        var lease: Lease? = null
    }

    private val current = AtomicReference(Generation())

    init {
        require(identity.isNotEmpty() && url.isMofuEndpoint()) {
            "Use an HTTPS credential endpoint and an account ID"
        }
    }

    /** Sign out without waiting for a login callback or a network timeout. */
    fun invalidate() {
        current.getAndSet(Generation()).ended.complete(Unit)
    }

    override suspend fun invoke(): String? {
        val generation = current.get()
        return generation.lock.withLock {
            if (generation.ended.isCompleted) return@withLock null
            generation.lease
                ?.takeIf { it.fresh() }
                ?.let {
                    return@withLock it.token
                }
            val lease = coroutineScope {
                val request = async { renew() }
                try {
                    select<Lease?> {
                        generation.ended.onAwait { null }
                        request.onAwait { it }
                    }
                } finally {
                    request.cancel()
                }
            }
            if (generation.ended.isCompleted) return@withLock null
            generation.lease = lease
            lease?.token
        }
    }

    private suspend fun renew(): Lease? {
        val credential = session()?.takeIf(String::isNotEmpty) ?: return null
        currentCoroutineContext().ensureActive()
        val request =
            Request.Builder()
                .url(url)
                .header("Authorization", "Bearer $credential")
                .post(ByteArray(0).toRequestBody())
                .build()
        val started = System.nanoTime()
        val wall = System.currentTimeMillis()
        val data = issue(request) ?: return null
        if (data["identity"]?.jsonPrimitive?.takeIf { it.isString }?.content != identity)
            return null
        val token =
            data["token"]?.jsonPrimitive?.takeIf { it.isString && it.content.isNotEmpty() }?.content
        val issued = data["serverTime"]?.jsonPrimitive?.longOrNull
        val expires = data["expiresAt"]?.jsonPrimitive?.longOrNull
        if (
            token == null ||
                token.length > 8192 ||
                token.any { it.code !in 33..126 } ||
                issued == null ||
                issued <= 0 ||
                expires == null ||
                expires <= issued
        ) {
            throw IOException("Invalid sync credential")
        }
        val ttl = minOf(3_600_000L, expires - issued)
        val lease = Lease(token, started, wall, ttl - minOf(30_000, ttl / 5))
        if (!lease.fresh()) throw IOException("Credential expired during issuance")
        return lease
    }

    private suspend fun issue(request: Request): JsonObject? =
        withContext(Dispatchers.IO) {
            val call = client.newCall(request)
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
                        401,
                        403 -> return@withContext null
                        200 -> Unit
                        else -> throw IOException("Token issuer returned HTTP ${response.code}")
                    }
                    if (response.body.source().request(16_385))
                        throw IOException("Credential response too large")
                    Json.parseToJsonElement(response.body.string()).jsonObject
                }
            } finally {
                closer.cancel()
            }
        }
}
