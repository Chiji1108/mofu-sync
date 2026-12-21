package dev.mofusync

import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.flow

/** A non-suspending computation over one read-only SQLite snapshot. */
typealias MofuRequest<T> = MofuReader.() -> T

class MofuReader
internal constructor(
    private val db: MofuDatabase,
    internal val scope: ScopeKey?,
) {
    internal var trace: ReadTrace? = null

    private fun run(sql: String, args: List<Any?>) =
        trace?.run(db.storage, sql, args) ?: db.storage.run(sql, args)

    private val owner = Thread.currentThread()
    internal var active = true
    internal var dependencies: MutableSet<String>? = mutableSetOf()
    val actorID
        get() = scope?.id

    internal fun hasSyncStorage(): Boolean {
        checkActive()
        return db.storage.hasSyncStorage
    }

    private fun checkActive() {
        check(active && Thread.currentThread() === owner) {
            "The read transaction has ended or changed threads"
        }
    }

    /**
     * Raw queries bind their own actor id. Use a conservative dependency set because arbitrary SQL
     * can depend on views or unmanaged tables.
     */
    fun sql(statement: String, args: List<Any?> = emptyList()): List<MofuRow> {
        checkActive()
        statement.checkStatement(read = true)
        dependencies = null
        return run(statement, args)
    }

    internal fun metadata(
        statement: String,
        args: List<Any?>,
        vararg tables: String,
    ): List<MofuRow> {
        checkActive()
        dependencies?.addAll(tables)
        return run(statement, args)
    }

    internal fun rows(
        query: Query<*>,
        target: MofuTable<*>? = null,
        statement: String = query.sql,
    ): List<MofuRow> {
        checkActive()
        require(query.database === db && (scope == null || query.scope == scope)) {
            "Different database or scope"
        }
        dependencies?.add(query.table.nameOfTable)
        target?.let { dependencies?.add(it.nameOfTable) }
        if (statement.contains("mofu_rows")) dependencies?.add("mofu_rows")
        if (query.external) dependencies = null
        return run(statement, query.args)
    }

    fun <R> from(table: MofuTable<R>) = Query(db, table, scope = scope)

    fun <R> all(table: MofuTable<R>): List<R> = all(from(table))

    fun <R> all(query: Query<R>): List<R> = rows(query).map(query.table::read)

    fun <R, T, I> all(query: JoinedQuery<R, T, I>): List<Joined<R, T, I>> = query.fetch(this)

    fun <P, C> all(query: FamilyQuery<P, C>): List<Family<P, C>> = query.fetch(this)

    fun <P, C> first(query: FamilyQuery<P, C>): Family<P, C>? = all(query.one()).firstOrNull()

    fun <R> first(query: Query<R>): R? = all(query.takeFirst()).firstOrNull()

    fun <R> count(query: Query<R>): Long =
        rows(query, statement = "SELECT count(*) AS n FROM (" + query.sql + ")").single().long("n")
}

private fun <T> Storage.snapshot(read: () -> T): T {
    run("PRAGMA query_only=ON")
    try {
        run("BEGIN DEFERRED")
        try {
            val value = read()
            run("COMMIT")
            return value
        } catch (e: Throwable) {
            runCatching { run("ROLLBACK") }
            throw e
        }
    } finally {
        run("PRAGMA query_only=OFF")
    }
}

suspend fun <T> MofuDatabase.fetch(request: MofuRequest<T>): T = fetch(null, request)

internal suspend fun <T> MofuDatabase.fetch(scope: ScopeKey?, request: MofuRequest<T>): T = access {
    snapshot {
        val reader = MofuReader(this@fetch, scope)
        try {
            reader.request()
        } finally {
            reader.active = false
        }
    }
}

/** Cold flow. Use shareIn or stateIn at the lifetime of the owning screen. */
fun <T> MofuDatabase.watch(request: MofuRequest<T>): Flow<T> = watch(null, request)

internal fun <T> MofuDatabase.watch(scope: ScopeKey?, request: MofuRequest<T>): Flow<T> = flow {
    var previous: Map<String, Long>? = null
    changes().collect {
        val next = access {
            snapshot {
                val versions =
                    run("SELECT name, revision FROM mofu_versions").associate {
                        it.text("name") to it.long("revision")
                    }
                if (previous?.all { (name, revision) -> versions[name] == revision } == true)
                    return@snapshot null
                val reader = MofuReader(this@watch, scope)
                try {
                    val result = reader.request()
                    val dependencies = reader.dependencies
                    previous =
                        dependencies
                            ?.takeIf { versions.keys.containsAll(it) }
                            ?.associateWith(versions::getValue)
                    Result.success(result)
                } finally {
                    reader.active = false
                }
            }
        }
        if (next != null) emit(next.getOrThrow())
    }
}
    .distinctUntilChanged()
