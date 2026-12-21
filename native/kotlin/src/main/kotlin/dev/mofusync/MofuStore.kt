package dev.mofusync

import kotlinx.coroutines.flow.Flow

/** A database or one actor's view of it. Every operation uses the receiver's scope. */
interface MofuStore {
    fun <R> from(table: MofuTable<R>): Query<R>

    /** Read a consistent snapshot, including generated SQL queries. */
    suspend fun <T> fetch(request: MofuRequest<T>): T

    /** Cold flow. Use shareIn or stateIn for the lifetime of the owning screen. */
    fun <T> watch(request: MofuRequest<T>): Flow<T>

    suspend fun <R> find(key: MofuKey<R>): R? = fetch { find(key) }

    fun <R> watch(key: MofuKey<R>): Flow<R?> = watch { find(key) }

    /** Run the request once. The diagnostic log omits bound values. */
    suspend fun <T> profile(request: MofuRequest<T>): MofuQueryProfile<T> = fetch {
        val log = ReadTrace()
        trace = log
        MofuQueryProfile(request(), log.statements.toList())
    }

    suspend fun <T> write(body: MofuTransaction.() -> T): T

    suspend fun <R> insert(table: MofuTable<R>, row: R) = write { insert(table, row) }

    suspend fun <R> insert(input: MofuInput<R>): R = write { insert(input) }

    suspend fun <R> upsert(input: MofuInput<R>): R = write { upsert(input) }

    suspend fun <R> insertMany(inputs: List<MofuInput<R>>): List<R> = write { insertMany(inputs) }

    suspend fun <R> upsertMany(inputs: List<MofuInput<R>>): List<R> = write { upsertMany(inputs) }
}
