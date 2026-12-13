package dev.mofusync.example.workspace

import android.content.Context
import androidx.room3.Room
import androidx.sqlite.driver.bundled.BundledSQLiteDriver
import dev.mofusync.room.Located
import dev.mofusync.room.Mofu
import dev.mofusync.room.Outcome
import dev.mofusync.room.Reference
import java.io.File
import java.util.UUID

suspend fun sessionToken(): String? = null

suspend fun start(context: Context): Pair<AppDatabase, Mofu> {
    // The app builds its database, as before.
    val db = Room.databaseBuilder<AppDatabase>(context, "workspace.db")
        .setDriver(BundledSQLiteDriver())
        .build()
    val mofu = Mofu.start(db) {
        server("https://workspace.example/sync")
        token(::sessionToken)
        // What is synced, and how, is in the generated definition. The app
        // says which of its entities hold it, and the column for the actor.
        holds(Sync.workspace) {
            tables(TaskEntity::class, MessageEntity::class, ReactionEntity::class, FileEntity::class)
            actor("workspace")
        }
        // Where this device keeps the bytes of photos, videos and documents.
        attachments(File(context.filesDir, "files"))
    }
    return db to mofu
}

suspend fun openChannel(mofu: Mofu) {
    // Hold a workspace: its tasks arrive whole, its messages by the channel.
    val workspace = mofu.open("workspaces/design-team")
    val channel = workspace.partition(MessageEntity::class, "development")

    // The newest page now, and every new message from here on.
    channel.want()

    // The person scrolls up.
    val held = channel.older()
    if (held.fromTheFirst) {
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
// and are with everyone in a moment. The bytes follow: the reference is
// sent when they are stored, and until then this device alone has it.
suspend fun sendPhoto(db: AppDatabase, mofu: Mofu, photo: File) {
    val workspace = mofu.open("workspaces/design-team")
    // Copied into this device's store and hashed. Nothing waits for the server.
    val file = workspace.attachments.create(photo, type = "image/jpeg", name = photo.name)
    val messageId = UUID.randomUUID().toString()
    db.files().insert(
        MessageEntity(id = messageId, workspace = "workspaces/design-team", channelId = "development", author = "charlie", body = ""),
        FileEntity(id = UUID.randomUUID().toString(), workspace = "workspaces/design-team", messageId = messageId, kind = "image", file = file.json),
    )
}

// What an image loader or a player is given: a file on this device, or a
// URL the server gives for a few minutes. Coil and Media3 take either.
// Null while the row is here and its bytes are not.
suspend fun source(mofu: Mofu, row: FileEntity): Any? {
    val reference = row.file?.let(Reference::parse) ?: return null
    return when (val located = mofu.open(row.workspace).attachments.locate(reference)) {
        is Located.OnDevice -> located.file
        is Located.OnServer -> located.url
        Located.Nowhere -> null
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
            is Outcome.Reset -> println("a change to ${op.table} was not sent, and will not be")
        }
    }
}
