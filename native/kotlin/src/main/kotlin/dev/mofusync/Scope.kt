package dev.mofusync

import kotlin.time.Duration
import kotlin.time.Duration.Companion.seconds

internal fun requireActorID(id: String) {
    require(id.isNotEmpty() && id != "." && id != ".." && '\u0000' !in id) {
        "Invalid sync actor id"
    }
    // Reject unpaired UTF-16 surrogates before SQLite or the URL encoder
    // replaces them, potentially addressing a different actor.
    id.encodeToByteArray(throwOnInvalidSequence = true)
}

internal data class ScopeKey(val kind: MofuActor, val id: String) {
    init {
        requireActorID(id)
    }

    fun validate(table: MofuTable<*>) {
        require(table.actorOfTable == kind.name) {
            "Table ${table.nameOfTable} is outside the ${kind.name} scope"
        }
    }
}

/**
 * Access generated tables in one actor. Use the database for offline-only access, or a client to
 * attach the matching network handle.
 */
class MofuScope
internal constructor(
    val database: MofuDatabase,
    internal val key: ScopeKey,
    val actor: SyncedActor?,
) : MofuWriter {
    val id
        get() = key.id

    val kind
        get() = key.kind

    init {
        require(kind.name in database.storage.definitions) { "Unknown actor " + kind.name }
    }

    fun <R> from(table: MofuTable<R>) = Query(database, table, scope = key)

    suspend fun <R> insert(table: MofuTable<R>, row: R) = write { insert(table, row) }

    override suspend fun <T> write(body: MofuTransaction.() -> T): T = database.write {
        scope = key
        body()
    }

    suspend fun <T> atomic(body: MofuTransaction.() -> T): T =
        database.atomic(kind, id) {
            scope = key
            body()
        }

    suspend fun <T> fetch(request: MofuRequest<T>) = database.fetch(key, request)

    fun <T> watch(request: MofuRequest<T>) = database.watch(key, request)

    internal fun connected() =
        checkNotNull(actor) { "Create this scope from a MofuClient to synchronize it" }

    fun <R> partition(table: MofuTable<R>, value: Any? = null) = connected().partition(table, value)

    suspend fun <R> loadRows(table: MofuTable<R>, keys: List<MofuKey<R>>) =
        connected().loadRows(table, keys)

    suspend fun sync(retries: Int = 1) = connected().sync(retries)

    suspend fun hold(pollEvery: Duration = 30.seconds, realtime: Boolean = false) =
        connected().hold(pollEvery, realtime)
}

fun MofuDatabase.scope(kind: MofuActor, id: String) = MofuScope(this, ScopeKey(kind, id), null)

fun MofuClient.scope(kind: MofuActor, id: String): MofuScope {
    val key = ScopeKey(kind, id)
    val actor = actor(kind, id)
    return MofuScope(actor.db, key, actor)
}
