package dev.mofusync.example.workspace

import android.content.Context
import androidx.room3.Room
import androidx.sqlite.driver.bundled.BundledSQLiteDriver
import dev.mofusync.room.AttachmentLocation
import dev.mofusync.room.Mofu
import dev.mofusync.room.AttachmentFiles
import dev.mofusync.room.Failure
import dev.mofusync.room.SyncedTables
import dev.mofusync.room.Reference
import java.io.File
import java.util.UUID
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch

suspend fun sessionToken(): String? = null

suspend fun start(context: Context, me: String): Pair<AppDatabase, Mofu> {
    // The app builds its database, as before: one for each person who signs in.
    val db = Room.databaseBuilder<AppDatabase>(context, "workspace-$me.db")
        .setDriver(BundledSQLiteDriver())
        .build()
    val mofu = Mofu.start(
        db,
        identity = me,
        server = "https://workspace.example/sync",
        token = ::sessionToken,
        tables = listOf(SyncedTables(Sync.workspace, TaskEntity::class, MessageEntity::class, ReactionEntity::class, FileEntity::class)),
        // Where this device keeps the bytes of photos, videos and documents.
        attachments = AttachmentFiles(File(context.filesDir, "files-$me")),
    )
    return db to mofu
}

// For a screen: `LaunchedEffect(channel) { channel.hold() }` keeps it for as long as the screen is there.
suspend fun openChannel(mofu: Mofu) = coroutineScope {
    val channel = mofu.actor(Sync.workspace, "design-team").partition<MessageEntity>("development")
    val held = launch { channel.hold() }

    // The person scrolls up.
    if (channel.ranges.value.firstOrNull()?.hasOlder == true) channel.loadOlder()

    // The person leaves the channel.
    held.cancel()
}

suspend fun send(db: AppDatabase, body: String) {
    // An ordinary write. A trigger records it in the same transaction, and
    // Mofu sends it when it can. Nothing of Mofu's is called.
    db.messages().insert(
        MessageEntity(
            id = UUID.randomUUID().toString(),
            workspace = "design-team",
            channelId = "development",
            author = "charlie",
            body = body,
        )
    )
}

// A message with a photo. The rows are written at once, as any rows are,
// and are with everyone in a moment. The bytes follow, and until they
// reach the server this device alone has them.
suspend fun sendPhoto(db: AppDatabase, mofu: Mofu, photo: File) {
    val workspace = mofu.actor(Sync.workspace, "design-team")
    // Copied into this device's store. Nothing waits for the server.
    val file = workspace.attachments.create(photo, type = "image/jpeg", name = photo.name)
    val messageId = UUID.randomUUID().toString()
    db.files().insert(
        MessageEntity(id = messageId, workspace = "design-team", channelId = "development", author = "charlie", body = ""),
        FileEntity(id = UUID.randomUUID().toString(), workspace = "design-team", messageId = messageId, kind = "image", file = file.json),
    )
}

// What an image loader or a player is given: a file on this device, or a
// URL on the server with the headers that say who is asking. Coil and
// Media3 take either. Null while the row is here and its bytes are not;
// the flow goes on, and says when they are.
suspend fun source(mofu: Mofu, row: FileEntity): Flow<AttachmentLocation?> {
    val reference = Reference.parse(row.file)
    return mofu.actor(Sync.workspace, row.workspace).attachments.location(reference).map { location ->
        when (location) {
            is AttachmentLocation.OnDevice, is AttachmentLocation.OnServer -> location
            AttachmentLocation.Pending, AttachmentLocation.Unavailable, null -> null
        }
    }
}

suspend fun listen(mofu: Mofu) {
    // An operation that was not applied. The row is already as the server has it;
    // this is for telling the person.
    mofu.failedChanges.collect { change ->
        when (val failure = change.failure) {
            is Failure.Rejected -> println("${change.table} was not saved: ${failure.reason}")
            Failure.RowDeleted -> println("${change.table} was deleted before your change arrived")
            Failure.Unknown -> println("a change to ${change.table} may not have been saved")
            Failure.NotSent -> println("a change to ${change.table} was not sent, and will not be")
        }
    }
}
