package dev.mofusync

import java.io.Closeable
import java.io.File
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*
import kotlinx.serialization.json.*

class MofuDatabase private constructor(internal val storage: Storage, disk: Boolean) : Closeable, MofuStore {
    companion object {
        /**
         * A null file opens an in-memory database. For a backed up Android file, supply a
         * markerFile in Context.noBackupFilesDir. Use recoverCopy only after confirming a restore.
         * Pending changes become unknown outcomes.
         */
        suspend fun open(
            schema: MofuSchema,
            file: File? = null,
            identity: String? = null,
            markerFile: File? = null,
            recoverCopy: Boolean = false,
        ): MofuDatabase =
            withContext(Dispatchers.IO) {
                MofuDatabase(
                    Storage.open(file, schema, identity, false, false, markerFile, recoverCopy),
                    file != null,
                )
            }

        /** Widgets and other processes open an already migrated file. No network is used. */
        suspend fun shared(
            schema: MofuSchema,
            file: File,
            identity: String? = null,
            readOnly: Boolean = true,
            markerFile: File? = null,
        ): MofuDatabase =
            withContext(Dispatchers.IO) {
                require(file.isFile) { "Open the database in the main app first" }
                MofuDatabase(
                    Storage.open(file, schema, identity, true, readOnly, markerFile, false),
                    true,
                )
            }
    }

    private val revisions =
        DatabaseChanges(
            storage,
            if (disk) {
                { storage.run("PRAGMA data_version").single().long("data_version") }
            } else null,
        )
    private var closed = false

    internal suspend fun <T> access(changed: Boolean = false, body: Storage.() -> T): T =
        withContext(Dispatchers.IO) {
            synchronized(storage) {
                check(!closed) { "Database closed" }
                val result = storage.body()
                if (changed) revisions.changed()
                result
            }
        }

    internal fun changes(): Flow<Unit> = revisions.listen()

    override suspend fun <T> fetch(request: MofuRequest<T>): T = fetch(null, request)

    override fun <T> watch(request: MofuRequest<T>): Flow<T> = watch(null, request)

    override fun <R> from(table: MofuTable<R>) = Query(this, table)

    suspend fun read(sql: String, args: List<Any?> = emptyList()): List<MofuRow> = access {
        sql.checkStatement(read = true)
        run("PRAGMA query_only=ON")
        try {
            run(sql, args)
        } finally {
            run("PRAGMA query_only=OFF")
        }
    }

    suspend fun execute(sql: String, args: List<Any?> = emptyList()) = write { execute(sql, args) }

    fun watch(sql: String, args: List<Any?> = emptyList()): Flow<List<MofuRow>> =
        changes().map { read(sql, args) }.distinctUntilChanged()

    override suspend fun <T> write(body: MofuTransaction.() -> T): T =
        access(changed = true) {
            transaction {
                val tx = MofuTransaction(this@MofuDatabase, this)
                try {
                    tx.body()
                } finally {
                    tx.active = false
                }
            }
        }

    suspend fun <T> atomic(actor: MofuActor, id: String, body: MofuTransaction.() -> T): T = write {
        requireActorID(id)
        require(actor.name in storage.definitions)
        execute(script("atomic"), listOf("${actor.name}/$id"))
        val result = body()
        execute("DELETE FROM mofu_atomic")
        result
    }

    fun failures(): Flow<List<FailedChange>> {
        if (!storage.hasSyncStorage) return flowOf(emptyList())
        return watch("SELECT id,outcome FROM mofu_outcomes ORDER BY id").map { rows ->
            rows.map { row ->
                parse(row.text("outcome")).jsonObject.failure(row.long("id"))
            }
        }
    }

    suspend fun acknowledge(change: FailedChange) {
        if (storage.hasSyncStorage) execute("DELETE FROM mofu_outcomes WHERE id=?", listOf(change.id))
    }

    override fun close() =
        synchronized(storage) {
            if (!closed) {
                closed = true
                revisions.close()
                storage.close()
            }
        }
}
