package dev.mofusync.example.workspace

import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import dev.mofusync.compose.*
import dev.mofusync.watchPage
import java.io.IOException
import kotlinx.coroutines.launch

@Composable
fun ChannelScreen(session: WorkspaceSession, workspace: String, channel: String) {
    MofuProvider(session.client.workspace(workspace)) {
        key(channel) { ChannelMessages(channel) }
    }
}

@Composable
private fun ChannelMessages(channel: String) {
    val scope = LocalMofuScope.current
    val partition = remember { scope.partition(Messages, channel) }
    val jobs = rememberCoroutineScope()
    var size by remember { mutableIntStateOf(50) }
    var failure by remember { mutableStateOf<String?>(null) }
    val history by scope.flowAsState(channel, size) { from(Messages).watchPage(size, channel) }
    val connection by scope.syncStatusAsState()

    scope.HoldSync(channel, onFailure = { failure = it.message }) { partition.hold() }
    LazyColumn {
        connection?.let { status -> item { Text(status.name) } }
        failure?.let { message -> item { Text(message) } }
        history.errorOrNull?.let { item { Text("Could not read this channel") } }
        history.valueOrNull?.let { window ->
            if (window.hasMoreLocal || window.ranges.lastOrNull()?.hasOlder == true) {
                item {
                    androidx.compose.material3.TextButton(
                        onClick = {
                            jobs.launch {
                                try {
                                    if (!window.hasMoreLocal) partition.loadOlder()
                                    size += 50
                                    failure = null
                                } catch (error: IOException) {
                                    failure = error.message
                                }
                            }
                        }
                    ) {
                        Text("Older messages")
                    }
                }
            }
            items(window.rows.asReversed(), key = { it.id }) { Text(it.body) }
        }
    }
}
