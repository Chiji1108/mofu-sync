package dev.mofusync.example.workspace

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Button
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.platform.LocalUriHandler
import dev.mofusync.room.Connection
import dev.mofusync.room.Mofu
import dev.mofusync.room.Status
import dev.mofusync.room.SyncedActor
import dev.mofusync.room.UnavailableException
import kotlinx.coroutines.launch

@Composable
fun ChannelScreen(db: AppDatabase, mofu: Mofu, workspaceId: String, channelId: String) {
    val workspace = remember(mofu, workspaceId) { mofu.actor(Sync.workspace, workspaceId) }
    val channel = remember(workspace, channelId) { workspace.partition<MessageEntity>(channelId) }
    // For as long as the screen is there.
    LaunchedEffect(channel) { channel.hold() }

    // Reading is the app's own, through Room, as before. Null until the query has run.
    val messages by remember(db, channelId) { db.messages().inChannel(channelId) }.collectAsState(null)
    val status by channel.status.collectAsState()
    val ranges by channel.ranges.collectAsState()
    val scope = rememberCoroutineScope()

    Column {
        ConnectionLine(workspace)
        if (ranges.firstOrNull()?.hasOlder == true) {
            Button(onClick = {
                scope.launch {
                    // Where Mofu has stopped trying, `ConnectionLine` says so already.
                    try { channel.loadOlder() } catch (_: UnavailableException) {}
                }
            }) { Text("Older") }
        }
        // What is here is shown, whatever else is so. Only where there is nothing is it said why.
        if (messages?.isEmpty() == true) {
            when (status) {
                Status.Loading -> Text("Loading…")
                Status.Ready -> Text("No messages yet")
                Status.Unavailable -> Text("These messages are not on this phone yet")
            }
        }
        LazyColumn {
            items(messages.orEmpty(), key = { it.id }) { Text(it.body) }
        }
    }
}

@Composable
fun ConnectionLine(workspace: SyncedActor) {
    val connection by workspace.connection.collectAsState()
    when (connection) {
        Connection.Synced -> {}
        Connection.Connecting -> Text("Connecting")
        Connection.Syncing -> Text("Syncing")
        Connection.Offline -> Text("Offline: your changes are kept")
        Connection.Incompatible -> {
            val links = LocalUriHandler.current
            Text("This version of the app cannot sync")
            Button(onClick = { links.openUri("https://play.google.com/store/apps/details?id=dev.mofusync.example.workspace") }) { Text("Update the app") }
        }
        Connection.Unauthenticated -> Text("Sign in again to sync")
        Connection.NoAccess -> Text("You no longer have access to this workspace")
        Connection.Deleted -> Text("This workspace was deleted")
        Connection.Removed -> Text("This workspace was removed from this phone")
    }
}
