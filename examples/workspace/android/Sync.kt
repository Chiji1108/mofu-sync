package dev.mofusync.example.workspace

import android.content.Context
import androidx.room3.Room
import androidx.sqlite.driver.bundled.BundledSQLiteDriver
import dev.mofusync.room.Mofu
import dev.mofusync.room.Why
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
        schema(1)
        table(TaskEntity::class) {
            actor(TaskEntity::workspace)
            counter(TaskEntity::votes)
        }
        table(MessageEntity::class) {
            actor(MessageEntity::workspace)
            partition(MessageEntity::channelId)
            paged()
        }
        table(ReactionEntity::class) {
            actor(ReactionEntity::workspace)
            goesWith(MessageEntity::class, ReactionEntity::messageId)
        }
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

suspend fun listen(mofu: Mofu) {
    // A change that did not hold. The row is already as the server has it;
    // this is for telling the person.
    mofu.told.collect { told ->
        when (val why = told.why) {
            is Why.Rejected -> println("${told.table} was not saved: ${why.reason}")
            Why.Gone -> println("${told.table} was deleted before your change arrived")
            Why.Removed -> println("a change to ${told.table} may not have been saved")
        }
    }
}
