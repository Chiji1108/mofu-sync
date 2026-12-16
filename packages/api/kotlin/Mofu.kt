// The proposed API of the Room client, as declarations. Nothing here is
// implemented: it is here so that the code on the site is checked by a
// compiler, and so that what cannot be said in types shows. It is compiled
// with the example app (examples/workspace/android).

package dev.mofusync.room

import androidx.room3.Entity
import androidx.room3.RoomDatabase
import java.io.File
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
    /** The column holds a reference to bytes kept outside the row. */
    val attachment: Boolean = false,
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
    /**
     * Where this device keeps the bytes of attachments, and the most room
     * they may take. One not yet stored on the server, or that a write
     * still to send references, is never removed to make room.
     */
    fun attachments(directory: File, maxBytes: Long? = null): Unit = TODO()
}

/**
 * What an attachment column holds: bytes kept outside the row, named. Mofu
 * makes one from a file, and the app writes [json] into a text column like
 * any value.
 */
data class Reference(
    /** The attachment id: 32 hex digits, made on the device. */
    val id: String,
    /** The number of bytes. */
    val size: Long,
    /** The media type, as the device said it. */
    val type: String,
    val name: String? = null,
    /** The app's own part, as JSON: a width, a duration. */
    val app: String? = null,
) {
    /** What the column holds. */
    val json: String get() = TODO()

    companion object {
        fun parse(json: String): Reference = TODO()
    }
}

/** Where the bytes of a reference are, for this device. */
sealed interface AttachmentLocation {
    /** Here, and whole. */
    data class OnDevice(val file: File) : AttachmentLocation
    /** On the server, at a URL that does not change. The headers say who is asking. */
    data class OnServer(val url: String, val headers: Map<String, String>) : AttachmentLocation
    /** The device that made it has not sent its bytes yet. */
    data object Pending : AttachmentLocation
    /** Released, or not this person's to read. */
    data object Nowhere : AttachmentLocation
}

/** An attachment this device made, on its way to the server. */
data class Upload(
    /** The attachment id. */
    val id: String,
    val size: Long,
    /** The bytes storage has taken. */
    val sent: Long,
    /** The server will not take it: "too large" or "taken". The write that references it comes back rejected. */
    val refused: String? = null,
)

/** The outcome of an operation of the app's, where it was not applied. */
data class OperationOutcome(
    /** Of this database alone, and never given again: of two that name one row, the greater is of the later write. */
    val id: Long,
    val actor: String,
    val table: String,
    /** The row's key, by column. */
    val key: Map<String, Any>,
    val change: Change,
    /** What it wrote, by column, and for a counter of an update what it added: to write again, or not. Null for a delete. */
    val values: Map<String, Any?>?,
    val outcome: Outcome,
)

enum class Change { Insert, Update, Delete }

sealed interface Outcome {
    /** The app's check on the server refused it, with its reason; or a column's resolution did. */
    data class Rejected(val reason: String): Outcome
    /** The row was deleted, or made again, before the change arrived. */
    data object Gone : Outcome
    /** No result will come (after a restore, say); whether it was applied is not known. */
    data object Removed : Outcome
    /**
     * Never sent, and it will not be: the sync actor was restored or let go of, or the app's sync contract changed what the
     * operation means.
     */
    data object Reset : Outcome
}

enum class Status {
    OFFLINE, SYNCING, SYNCED, INCOMPATIBLE,
    /**
     * Nobody is signed in at the server, or another than the database's account. Like the two that follow it is what the
     * server has said: nothing is tried again until the app calls `connect()`, and the rows, the changes and the files are kept.
     */
    UNAUTHENTICATED,
    /** The person may not connect to this sync actor. */
    REFUSED,
    /** The sync actor is no more. */
    ENDED,
    /**
     * This database's client id is not the one this installation is known by,
     * or the server has applied changes it never sent: it may have come from
     * a backup or from another device. Nothing
     * is sent or received until the app calls `startAsNewClient()`.
     */
    CLIENT_UNCONFIRMED,
}

/**
 * Rows of a partition that this device holds with none missing between them: those whose arrival is greater than [after],
 * and no greater than [through].
 */
data class HeldRange(
    /** 0 where the first row of all is held: there is nothing older to ask for. */
    val after: Long,
    /** Null where the newest row is held: new rows join this range as they come. */
    val through: Long?,
)

/**
 * What Mofu keeps of each row the sync actor has confirmed, or the app has written. The app names this
 * among its database's entities, and Room makes the table; Mofu alone writes it.
 * An app's query reads [arrival], the order in which rows reached the actor, and
 * whether [pending] is null, and finds them by the first three.
 */
@Entity(tableName = "mofu_rows", primaryKeys = ["actor", "table", "key"])
class MofuRow(
    /** The sync actor's name, as the app's own column holds it. */
    val actor: String,
    val table: String,
    /** `quote(id)`; of a key of several columns `quote(a) || ',' || quote(b)`, in the key's order, without the actor's column. */
    val key: String,
    /** Null where the row the app sees is not the one confirmed: deleted and made again, say. */
    val arrival: Long?,
    /**
     * Not null where the app has written the row and the actor has not answered yet, sent or not. Which
     * number it is, is Mofu's own.
     */
    val pending: Long?,
    /** Mofu's own: what it holds may change with any version. */
    val record: ByteArray,
)

/**
 * Letting go of a sync actor would lose what only this device has. Nothing was changed.
 *
 * @property writes a change the actor has not answered, sent or not: `waitForPendingWrites` waits for it.
 * @property uploads a file the server is not known to have: on its way, or refused, for which no wait
 * helps. [Mofu.Attachments.uploads] says which.
 */
class PendingChangesException(val writes: Boolean, val uploads: Boolean) : Exception("not let go of: something is only on this device")

class Mofu private constructor() {
    companion object {
        /**
         * The database is the app's own, already built and migrated. The
         * app's tables are read as SQLite reports them and compared with
         * the definitions; this throws with what differs, and where
         * [MofuRow] is not among its entities. Then Mofu's other
         * tables and its triggers are made to match.
         *
         * [account] is whose the database is: the person signed in, named as the app's Worker names them to the sync
         * actor. The first one it is opened for has it from then on, and opening it for another throws before anything is
         * read. Until someone is signed in the app uses its database without Mofu.
         */
        suspend fun start(database: RoomDatabase, account: String, config: Config.() -> Unit): Mofu = TODO()
    }

    /** A sync actor, by its name. This alone connects to nothing and stores nothing. */
    fun actor(name: String): Actor = TODO()
    /**
     * The outcomes of operations that were not applied. The rows are already as the server has them. Each is kept in the
     * database until `collect` has returned from it: where the app is closed before, it is told again.
     */
    val outcomes: Flow<OperationOutcome> get() = TODO()
    /**
     * The sync actors this device has something for that they may not have, by name, those not connected too:
     * a change of the app's they have not answered, of a row deleted or let go of as well, or a file not known
     * to be stored ([Attachments.uploads]). It is what `letGo` fails on. Empty, nothing is lost by signing out.
     */
    val pending: Flow<Set<String>> get() = TODO()
    /**
     * Go on as a new client, where the status is CLIENT_UNCONFIRMED. The
     * database takes a new client id, and every sync actor it holds is reset:
     * what was not confirmed leaves the outbox and comes through `outcomes`
     * as Removed, since the database it came from may have sent it. Rows are
     * kept, and each actor is then taken whole.
     */
    suspend fun startAsNewClient(): Unit = TODO()

    /** One sync actor, as this device has it. */
    class Actor {
        /**
         * Hold it, and stay connected to it: its rows arrive in the app's
         * tables, and what the app writes there is sent. Connects again by
         * itself after a connection is lost. It does not wait to be
         * connected: `status` says.
         */
        suspend fun connect(): Unit = TODO()
        /** Disconnect, and stay so. Its rows stay, and what the app writes to them is recorded, and sent once connected again. */
        suspend fun disconnect(): Unit = TODO()
        /**
         * Stop holding it. Its rows and files are removed from this device;
         * nothing is deleted on the server. Where that would lose something, it
         * throws [PendingChangesException] and changes nothing. With [discard] it
         * goes on: the changes come through `outcomes`, Reset where they were never
         * sent and Removed where they were and may have been applied, and the files are gone.
         */
        suspend fun letGo(discard: Boolean = false): Unit = TODO()
        /**
         * Wait until the actor has answered everything written on this device up to the call. What is
         * written after is not waited for. Answered is not accepted: what was refused comes through
         * `outcomes`. It sends nothing that would not be sent without it: where the device is not connected
         * it waits, until the coroutine is cancelled. Bytes of files are not waited for ([Attachments.uploads]).
         */
        suspend fun waitForPendingWrites(): Unit = TODO()
        val status: StateFlow<Status> get() = TODO()
        /** Bytes kept outside the rows: photos, videos, documents. */
        val attachments: Attachments get() = TODO()
        /** One partition of a table. */
        fun partition(entity: KClass<*>, value: String): Partition = TODO()
        /** Rows by their keys, brought in over the socket and held from then on. */
        suspend fun fetch(entity: KClass<*>, vararg keys: String): Unit = TODO()
    }

    /** The attachments of one sync actor. An attachment belongs to the actor it was made for. */
    class Attachments {
        /**
         * Make an attachment from a file. The file is copied into this
         * device's store, and sending goes on in the background,
         * through restarts of the app. What comes back is written into a
         * row like any value. The row does not wait for the bytes, nor the
         * bytes for the row.
         */
        suspend fun create(file: File, type: String, name: String? = null, app: String? = null): Reference = TODO()
        /**
         * Where the bytes are, from now on: once it is known, on each change,
         * and again when the device is back online. No bytes are fetched.
         */
        fun location(reference: Reference): Flow<AttachmentLocation> = TODO()
        /** Bring the bytes to this device, and keep them while there is room. */
        suspend fun download(reference: Reference): File = TODO()
        /** The attachments on their way. */
        val uploads: Flow<List<Upload>> get() = TODO()
    }

    /** What asks for a page comes back with the range it is then in, and with null where the partition was let go of. */
    class Partition {
        /** Take the newest page, and every new row from now on. */
        suspend fun want(): HeldRange? = TODO()
        /** Take the page before a range, and without one the page before the newest rows held now. */
        suspend fun older(range: HeldRange? = null): HeldRange? = TODO()
        /** Take the page after a range. Where it meets the next one the two are one. */
        suspend fun newer(range: HeldRange): HeldRange? = TODO()
        /** Take a page on each side of an arrival, and the newest page as [want] does: where someone stopped reading, say. */
        suspend fun around(arrival: Long): HeldRange? = TODO()
        /** What is held, the oldest first. Between one range and the next there may be rows this device does not have. */
        val ranges: Flow<List<HeldRange>> get() = TODO()
        /** Stop receiving it, and remove its rows from this device. What was written to them is still sent. */
        suspend fun letGo(): Unit = TODO()
    }
}
