// The proposed API of the Room client, as declarations. Nothing here is
// implemented: it is here so that the code on the site is checked by a
// compiler, and so that what cannot be said in types shows. It is compiled
// with the example app (examples/workspace/android).

package dev.mofusync.room

import androidx.room3.RoomDatabase
import kotlin.reflect.KClass
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.StateFlow

/** Rows that were in a table before it was first synced. */
enum class Existing {
    /** They are sent to the sync actor, and merge with what it has. */
    KEEP,
    /** They are removed, and the sync actor's are taken. */
    REPLACE,
}

enum class ColumnType { INTEGER, REAL, TEXT, BLOB }

/** What is sent of a write to a column. How the sync actor resolves it is the server's alone. */
enum class Representation {
    /** The value written, and the version it was written on. Every write is sent. */
    VALUE,
    /** How much was added. */
    COUNTER,
    /** The elements added and removed. */
    SET,
    /** The keys set and removed. */
    MAP,
    /** A merge payload of the column's format. */
    PAYLOAD,
}

/** One column of a synced table. */
data class ColumnDefinition(
    val name: String,
    val type: ColumnType,
    val nullable: Boolean,
    val representation: Representation,
    /** For PAYLOAD: the name of the format. */
    val format: String? = null,
)

/** The row each row of a table follows, and the columns that hold its key. */
data class Follows(val table: String, val by: List<String>)

/** One synced table. */
data class TableDefinition(
    val name: String,
    val key: List<String>,
    val columns: List<ColumnDefinition>,
    val partitionBy: String? = null,
    val paged: Boolean = false,
    val follows: Follows? = null,
)

/** A sync definition: what `mofu generate` writes. The app does not write one. */
data class Definition(
    /** The form of this value. A client refuses one it was not built for. */
    val format: Int,
    /** The name of this kind of sync actor. */
    val actor: String,
    /** What the device says in hello, and the actor compares. */
    val digest: String,
    val tables: List<TableDefinition>,
)

/** One kind of sync actor a device holds, and where its rows are in the app's tables. */
class Holds {
    /** The column, in each of the tables, that holds the name of the sync actor a row belongs to. */
    fun actor(column: String): Unit = TODO()
    /** The app's entities for the definition, found by their table names. One not given is not held on this device. */
    fun tables(vararg entities: KClass<*>): Unit = TODO()
    /** What is done with rows that were in a table before it was first synced. */
    fun existing(entity: KClass<*>, rows: Existing): Unit = TODO()
}

class Config {
    /** Where the app's Worker is. A sync actor's name is added to it. */
    fun server(url: String): Unit = TODO()
    /** Asked for before each connection: what the app's Worker knows the person by. */
    fun token(token: suspend () -> String?): Unit = TODO()
    /** A generated definition, and the app's tables that hold it. */
    fun holds(definition: Definition, told: Holds.() -> Unit): Unit = TODO()
}

/** The outcome of an operation of the app's, where it was not applied. */
data class OperationOutcome(val actor: String, val table: String, val outcome: Outcome)

sealed interface Outcome {
    /** The app's check on the server refused it, with its reason; or a column's resolution did. */
    data class Rejected(val reason: String): Outcome
    /** The row was deleted, or made again, before the change arrived. */
    data object Gone : Outcome
    /** No result will come (after a restore, say); whether it was applied is not known. */
    data object Removed : Outcome
    /**
     * Never sent, and it will not be: the sync actor was restored, or the app's sync contract changed what the
     * operation means. [values] is what it wrote, by column, to write again or not; null for a delete.
     */
    data class Reset(val values: Map<String, Any?>?) : Outcome
}

enum class Status {
    OFFLINE, SYNCING, SYNCED, INCOMPATIBLE, REFUSED,
    /**
     * This database's client id is not the one this installation is known by:
     * the database may have come from a backup or from another device. Nothing
     * is sent or received until the app calls `startAsNewClient()`.
     */
    CLIENT_UNCONFIRMED,
}

/** How much of a partition this device holds. */
data class Held(
    /** Every row from the first is held: there is nothing older to ask for. */
    val fromTheFirst: Boolean,
)

class Mofu private constructor() {
    companion object {
        /**
         * The database is the app's own, already built and migrated. The
         * app's tables are read as SQLite reports them and compared with
         * the definitions; this throws with what differs. Then Mofu's
         * tables and triggers are made to match.
         */
        suspend fun start(database: RoomDatabase, config: Config.() -> Unit): Mofu = TODO()
    }

    /** Begin holding a sync actor. Its rows arrive in the app's tables. */
    suspend fun open(actor: String): Actor = TODO()
    /** Stop holding it. Its rows are removed from this device; nothing is deleted on the server. */
    suspend fun close(actor: String): Unit = TODO()
    /** The outcomes of operations that were not applied. The rows are already as the server has them. */
    val outcomes: Flow<OperationOutcome> get() = TODO()
    /**
     * Go on as a new client, where the status is CLIENT_UNCONFIRMED. The
     * database takes a new client id, and every sync actor it holds is reset:
     * what was not confirmed leaves the outbox and comes through `outcomes`
     * as Removed, since the database it came from may have sent it. Rows are
     * kept, and each actor is then taken whole.
     */
    suspend fun startAsNewClient(): Unit = TODO()

    /** One sync actor this device holds. */
    class Actor {
        val status: StateFlow<Status> get() = TODO()
        /** One partition of a table. */
        fun partition(entity: KClass<*>, value: String): Partition = TODO()
        /** Rows by their keys, brought in over the socket and held from then on. */
        suspend fun fetch(entity: KClass<*>, vararg keys: String): Unit = TODO()
    }

    class Partition {
        /** Take the newest page, and every new row from now on. */
        suspend fun want(): Held = TODO()
        /** Take the page before what is held. */
        suspend fun older(): Held = TODO()
        /** Stop receiving it, and remove its rows from this device. */
        suspend fun letGo(): Unit = TODO()
    }
}
