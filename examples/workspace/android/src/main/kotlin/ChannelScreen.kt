package dev.mofusync.example.workspace

import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import dev.mofusync.watchPage
import java.io.IOException
import kotlinx.coroutines.launch

@Composable
fun ChannelScreen(session: WorkspaceSession, workspace: String, channel: String) {
    // Recreate all remembered state before the first frame of a new account.
    key(session, workspace, channel) {
        val scope = remember { session.client.workspace(workspace) }
        val actor = checkNotNull(scope.actor)
        val partition = remember { scope.partition(Messages, channel) }
        val jobs = rememberCoroutineScope()
        var size by remember { mutableIntStateOf(50) }
        var failure by remember { mutableStateOf<String?>(null) }
        val history = remember(size) { scope.from(Messages).watchPage(size, channel) }
        val page by history.collectAsState(initial = null)
        val connection by actor.status.collectAsState()

        LaunchedEffect(scope) {
            try {
                partition.hold()
            } catch (error: IOException) {
                failure = error.message
            }
        }
        LazyColumn {
            item { Text(connection.name) }
            failure?.let { message -> item { Text(message) } }
            page?.let { window ->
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
}
