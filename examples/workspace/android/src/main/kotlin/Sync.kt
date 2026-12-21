package dev.mofusync.example.workspace

import dev.mofusync.*
import java.io.Closeable
import java.io.File
import java.util.UUID
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch

/** One private database per account, one credential provider for all actors. */
class WorkspaceSession
private constructor(
    val db: MofuDatabase,
    val client: MofuClient,
    val identity: String,
) : Closeable {
    val person = client.actor(Sync.person, identity)

    companion object {
        suspend fun open(
            origin: String,
            identity: String,
            file: File?,
            login: suspend () -> String?,
        ): WorkspaceSession {
            val base = origin.trimEnd('/')
            val token = SyncToken("$base/api/mofu/token", identity, session = login)
            val db = MofuDatabase.open(Sync.schema, file, identity)
            return WorkspaceSession(db, MofuClient(db, "$base/sync", token = token), identity)
        }
    }

    suspend fun refresh(workspace: String) = coroutineScope {
        launch { person.sync() }
        client.workspace(workspace).sync()
    }

    fun messages(workspace: String, channel: String) =
        db.workspace(workspace)
            .from(Messages)
            .where(Messages.channelId eq channel)
            .orderBy(Messages.byArrival(), Messages.id.asc())

    suspend fun send(workspace: String, channel: String, body: String) {
        db.workspace(workspace)
            .insertMessages(UUID.randomUUID().toString(), channel, identity, body)
    }

    override fun close() = db.close()
}
