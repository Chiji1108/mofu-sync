// The proposed API of the Room client, as declarations. Nothing here is
// implemented, and unlike the other clients' it has not been compiled:
// it is written from Room 3's documentation.

package dev.mofusync.room

import androidx.room3.RoomDatabase
import kotlin.reflect.KClass
import kotlin.reflect.KProperty1
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.StateFlow

/** Rows that were in a table before it was first synced. */
enum class Existing {
    /** They are sent to the sync actor, and merge with what it has. */
    KEEP,
    /** They are removed, and the sync actor's are taken. */
    REPLACE,
}

/** What Mofu is told of one synced table. The columns are the entity's own properties. */
class Table<E : Any> {
    /** The column that holds the name of the sync actor a row belongs to. */
    fun actor(column: KProperty1<E, String>): Unit = TODO()
    /** A column held as a counter: what is sent is how much was added. */
    fun counter(column: KProperty1<E, Long>): Unit = TODO()
    /** The column that says which partition a row is in. It never changes. */
    fun partition(column: KProperty1<E, String>): Unit = TODO()
    /** Held by the page: the newest rows, and older ones as the app asks. */
    fun paged(): Unit = TODO()
    /** The row each row of this table goes with, and the columns that hold its key. */
    fun goesWith(parent: KClass<*>, vararg by: KProperty1<E, *>): Unit = TODO()
    fun existing(rows: Existing): Unit = TODO()
}

class Config {
    /** Where the app's Worker is. A sync actor's name is added to it. */
    fun server(url: String): Unit = TODO()
    /** Asked for before each connection: what the app's Worker knows the person by. */
    fun token(token: suspend () -> String?): Unit = TODO()
    /** The number of the app's schema for its synced tables. */
    fun schema(number: Int): Unit = TODO()
    fun <E : Any> table(entity: KClass<E>, told: Table<E>.() -> Unit): Unit = TODO()
}

/** A change of the app's that did not hold, and why. */
data class Told(val actor: String, val table: String, val why: Why)

sealed interface Why {
    /** The app's check on the server refused it, with its reason; or a column's rule did. */
    data class Rejected(val reason: String) : Why
    /** The row was deleted, or made again, before the change arrived. */
    data object Gone : Why
    /** The database was put back from a copy; whether the change was applied is not known. */
    data object Removed : Why
}

enum class Status { OFFLINE, SYNCING, SYNCED, UPDATE_NEEDED, REFUSED }

/** How much of a partition this device holds. */
data class Held(
    /** Every row from the first is held: there is nothing older to ask for. */
    val fromTheFirst: Boolean,
)

class Mofu private constructor() {
    companion object {
        /**
         * The database is the app's own, already built and migrated. Mofu's
         * tables and triggers are made to match the app's tables here.
         */
        suspend fun start(database: RoomDatabase, config: Config.() -> Unit): Mofu = TODO()
    }

    /** Begin holding a sync actor. Its rows arrive in the app's tables. */
    suspend fun open(actor: String): Actor = TODO()
    /** Stop holding it. Its rows are removed from this device; nothing is deleted on the server. */
    suspend fun close(actor: String): Unit = TODO()
    /** Changes that did not hold. The rows are already as the server has them. */
    val told: Flow<Told> get() = TODO()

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
