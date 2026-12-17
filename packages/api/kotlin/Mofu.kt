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

/** A definition, and the app's entities that hold its rows. Each has one column more, named as the definition's actor is. */
class SyncedTables(val definition: Definition, vararg val entities: KClass<*>)

/** Where this device keeps the bytes of attachments, and the most room they may take. */
class AttachmentFiles(val directory: File, val maxBytes: Long? = null)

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
    val meta: String? = null,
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
    data object Unavailable : AttachmentLocation
}

enum class UploadRejected { TooLarge, IdTaken }

/** An attachment this device made, on its way to the server. */
data class Upload(
    /** The attachment id. */
    val id: String,
    val size: Long,
    /** The bytes storage has taken. */
    val sent: Long,
    /** The server will not take it. The write that references it comes back rejected. */
    val rejected: UploadRejected? = null,
)

/** A change the server did not apply. The row is already as the server has it. */
data class FailedChange(
    val id: Long,
    val actor: ActorName,
    val table: String,
    val key: Map<String, Any>,
    val change: Change,
    val values: Map<String, Any?>?,
    val failure: Failure,
)

data class ActorName(val kind: String, val id: String)

enum class Change { Insert, Update, Delete }

sealed interface Failure {
    data class Rejected(val reason: String) : Failure
    data object RowDeleted : Failure
    /** It may have been applied. */
    data object Unknown : Failure
    /** It was not applied, and will not be. */
    data object NotSent : Failure
}

/**
 * Whether what is asked of is here. `Ready`: it is, and nothing there is nothing to show. `Loading`: it is coming.
 * `Unavailable`: it is not here and cannot come now; the actor's `connection` says why.
 */
enum class Status { Loading, Ready, Unavailable }

/** How this device stands with a sync actor. */
enum class Connection {
    /** Not tried yet, or being tried. */
    Connecting,
    /** Not connected. Changes are kept and sent later, and Mofu tries again. */
    Offline,
    /** Connected, with changes still to send or to receive. */
    Syncing,
    /** Nothing to send, and everything received. */
    Synced,
    /**
     * The server does not take this app's sync contract: the app must be updated, or the server is mid-deploy.
     * Changes are kept, and Mofu tries again.
     */
    Incompatible,
    /**
     * Nobody is signed in at the server, or another than the database's. With this and the three that follow Mofu has stopped trying by
     * itself: nothing is tried again until the app calls `retry()`, and the rows, the changes and the files are kept.
     */
    Unauthenticated,
    /** The person may not connect to this sync actor. */
    NoAccess,
    /** The sync actor is no more. */
    Deleted,
    /** The app took it off this device. */
    Removed,
}

/**
 * What was waited for will not come: Mofu has stopped trying to reach the sync actor. [reason] is the connection: `Unauthenticated`,
 * `NoAccess`, `Deleted` or `Removed`. What was brought in before it stays.
 */
class UnavailableException(val reason: Connection) : Exception("the sync actor cannot be reached: $reason")

/**
 * Rows of a partition that this device holds with none missing between them: those whose arrival is greater than [after],
 * and no greater than [through].
 */
data class HeldRange(
    val after: Long,
    /** Null where the newest row is held: new rows join this range as they come. */
    val through: Long?,
) {
    val hasOlder get() = after > 0
    val hasNewer get() = through != null
}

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
 * helps. `uploads` says which.
 */
class PendingChangesException(val writes: Boolean, val uploads: Boolean) : Exception("not let go of: something is only on this device")

class Mofu private constructor() {
    companion object {
        /** [identity] is who is signed in, as the server names them. Room has run its migrations. */
        suspend fun start(
            database: RoomDatabase,
            identity: String,
            server: String,
            token: suspend () -> String?,
            tables: List<SyncedTables>,
            attachments: AttachmentFiles? = null,
        ): Mofu = TODO()
    }

    /** A sync actor. This alone connects to nothing and stores nothing. */
    fun actor(definition: Definition, id: String): SyncedActor = TODO()
    val failedChanges: Flow<FailedChange> get() = TODO()
    val pending: StateFlow<Set<ActorName>> get() = TODO()
}

class SyncedActor internal constructor(val id: String) {
    /** Stay connected, until the coroutine is cancelled. */
    suspend fun hold(): Nothing = TODO()
    /** Try again now: where Mofu has stopped, or rather than wait for its next try. */
    fun retry(): Unit = TODO()
    /** Of the tables that are held whole. */
    val status: StateFlow<Status> get() = TODO()
    val connection: StateFlow<Connection> get() = TODO()
    fun partition(entity: KClass<*>, value: String): Partition = TODO()
    inline fun <reified E : Any> partition(value: String): Partition = partition(E::class, value)
    /** Each key as its columns, in the key's order. It waits, and fails, as the loads of a [Partition] do. */
    suspend fun loadRows(entity: KClass<*>, vararg keys: List<Any>): Unit = TODO()
    /** Until the actor has answered everything written up to the call. It waits, and fails, as the loads of a [Partition] do. */
    suspend fun waitForPendingWrites(): Unit = TODO()
    /** Throws [PendingChangesException], and changes nothing, where something is only on this device. */
    suspend fun removeFromDevice(discardChanges: Boolean = false): Unit = TODO()
    val attachments: Attachments get() = TODO()
}

class Attachments internal constructor() {
    suspend fun create(file: File, type: String, name: String? = null, meta: String? = null): Reference = TODO()
    fun location(reference: Reference): StateFlow<AttachmentLocation?> = TODO()
    suspend fun download(reference: Reference): File = TODO()
    val uploads: StateFlow<List<Upload>> get() = TODO()
}

/**
 * One partition of a table, in one sync actor. Naming it does nothing.
 *
 * Each `load…` ends once the rows are in the app's table, and holds the partition until then. Where what it asks for is here already,
 * it ends at once, connected or not. While Mofu itself goes on trying (`Connecting`, `Offline`, `Incompatible`) it waits, until the
 * coroutine is cancelled. Where Mofu has stopped trying it throws [UnavailableException].
 */
class Partition internal constructor() {
    /** Keep it on this device and up to date, and its actor connected, until the coroutine is cancelled. */
    suspend fun hold(): Nothing = TODO()
    val status: StateFlow<Status> get() = TODO()
    suspend fun loadNewest(): Unit = TODO()
    /** The page before [range], or before the newest rows held where none is named. */
    suspend fun loadOlder(range: HeldRange? = null): Unit = TODO()
    suspend fun loadNewer(range: HeldRange): Unit = TODO()
    /** A page on each side of an arrival, and the newest page. */
    suspend fun loadAround(arrival: Long): Unit = TODO()
    val ranges: StateFlow<List<HeldRange>> get() = TODO()
}
