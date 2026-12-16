package dev.mofusync.example.workspace

import android.content.Context
import androidx.room3.Room
import androidx.sqlite.driver.bundled.BundledSQLiteDriver
import dev.mofusync.room.AttachmentLocation
import dev.mofusync.room.Mofu
import dev.mofusync.room.Outcome
import dev.mofusync.room.Reference
import java.io.File
import java.util.UUID
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.map

suspend fun sessionToken(): String? = null

suspend fun start(context: Context, me: String): Pair<AppDatabase, Mofu> {
    // The app builds its database, as before: one for each person who signs in.
    val db = Room.databaseBuilder<AppDatabase>(context, "workspace-$me.db")
        .setDriver(BundledSQLiteDriver())
        .build()
    val mofu = Mofu.start(db, account = me) {
        server("https://workspace.example/sync")
        token(::sessionToken)
        // What is synced, and how, is in the generated definition. The app
        // says which of its entities hold it, and the column for the actor.
        holds(Sync.workspace) {
            tables(TaskEntity::class, MessageEntity::class, ReactionEntity::class, FileEntity::class)
            actor("workspace")
        }
        // Where this device keeps the bytes of photos, videos and documents.
        attachments(File(context.filesDir, "files-$me"))
    }
    return db to mofu
}

suspend fun openChannel(mofu: Mofu) {
    // Hold a workspace: its tasks arrive whole, its messages by the channel.
    val workspace = mofu.actor("workspaces/design-team")
    workspace.connect()
    val channel = workspace.partition(MessageEntity::class, "development")

    // The newest page now, and every new message from here on.
    channel.want()

    // The person scrolls up.
    val held = channel.older()
    if (held?.after == 0L) {
        // Nothing older to ask for: the app shows the start of the channel.
    }

    // The person leaves the channel.
    channel.letGo()
}

suspend fun send(db: AppDatabase, body: String) {
    // An ordinary write. A trigger records it in the same transaction, and
    // Mofu sends it when it can. Nothing of Mofu's is called.
    db.messages().insert(
        MessageEntity(
            id = UUID.randomUUID().toString(),
            workspace = "workspaces/design-team",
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
    val workspace = mofu.actor("workspaces/design-team")
    // Copied into this device's store. Nothing waits for the server.
    val file = workspace.attachments.create(photo, type = "image/jpeg", name = photo.name)
    val messageId = UUID.randomUUID().toString()
    db.files().insert(
        MessageEntity(id = messageId, workspace = "workspaces/design-team", channelId = "development", author = "charlie", body = ""),
        FileEntity(id = UUID.randomUUID().toString(), workspace = "workspaces/design-team", messageId = messageId, kind = "image", file = file.json),
    )
}

// What an image loader or a player is given: a file on this device, or a
// URL on the server with the headers that say who is asking. Coil and
// Media3 take either. Null while the row is here and its bytes are not;
// the flow goes on, and says when they are.
suspend fun source(mofu: Mofu, row: FileEntity): Flow<AttachmentLocation?> {
    val reference = Reference.parse(row.file)
    return mofu.actor(row.workspace).attachments.location(reference).map { location ->
        when (location) {
            is AttachmentLocation.OnDevice, is AttachmentLocation.OnServer -> location
            AttachmentLocation.Pending, AttachmentLocation.Nowhere -> null
        }
    }
}

suspend fun listen(mofu: Mofu) {
    // An operation that was not applied. The row is already as the server has it;
    // this is for telling the person.
    mofu.outcomes.collect { op ->
        when (val outcome = op.outcome) {
            is Outcome.Rejected -> println("${op.table} was not saved: ${outcome.reason}")
            Outcome.Gone -> println("${op.table} was deleted before your change arrived")
            Outcome.Removed -> println("a change to ${op.table} may not have been saved")
            Outcome.Reset -> println("a change to ${op.table} was not sent, and will not be")
        }
    }
}
