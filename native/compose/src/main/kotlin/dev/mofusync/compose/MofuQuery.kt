package dev.mofusync.compose

import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.State
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.repeatOnLifecycle
import dev.mofusync.MofuDatabase
import dev.mofusync.MofuRequest
import dev.mofusync.MofuScope
import dev.mofusync.SyncStatus
import dev.mofusync.watch
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.flow.flow

/** The local read can succeed with no rows or with a null value while sync is offline. */
sealed interface MofuQueryState<out T> {
    data object Loading : MofuQueryState<Nothing>
    data class Ready<T>(val value: T) : MofuQueryState<T>
    data class Failed(val error: Exception) : MofuQueryState<Nothing>

    val valueOrNull: T? get() = (this as? Ready)?.value
    val errorOrNull: Exception? get() = (this as? Failed)?.error
}

val LocalMofuScope = staticCompositionLocalOf<MofuScope> {
    error("Wrap this screen in MofuProvider(scope) or use an explicit scope")
}

/** Clear remembered screen state when the file, actor or network client changes. */
@Composable
fun MofuProvider(scope: MofuScope, content: @Composable () -> Unit) {
    key(scope.database, scope.kind, scope.id, scope.actor) {
        val current = remember { scope }
        CompositionLocalProvider(LocalMofuScope provides current, content = content)
    }
}

/**
 * Read a single local snapshot and repeat on relevant commits. Include every
 * input that changes the request in [inputs], e.g. queryAsState(day) { ... }.
 */
@Composable
fun <T> MofuScope.queryAsState(
    vararg inputs: Any?,
    request: MofuRequest<T>,
): State<MofuQueryState<T>> = flowAsState(*inputs) { watch(request) }

// Keep the dynamic inputs together as a structural key. A spread vararg
// passed directly to Compose key() can lose changes to individual inputs.
/** Read a local file without an actor. Applies no actor filter. */
@Composable
fun <T> MofuDatabase.queryAsState(
    vararg inputs: Any?,
    request: MofuRequest<T>,
): State<MofuQueryState<T>> = key(this, inputs.toList()) { collectQuery { watch(request) } }

/** Use a generated Flow such as watchPage, a delivery status, or typed SQL. */
@Composable
fun <T> MofuScope.flowAsState(
    vararg inputs: Any?,
    source: MofuScope.() -> Flow<T>,
): State<MofuQueryState<T>> =
    key(database, kind, id, actor, inputs.toList()) { collectQuery { source() } }

@Composable
private fun <T> collectQuery(source: () -> Flow<T>): State<MofuQueryState<T>> {
    // Key the state object, not just its collection job. No previous result
    // can be read in the composition that switches to another account.
    val latest by rememberUpdatedState(source)
    val states = remember {
        flow<MofuQueryState<T>> {
            latest().collect { emit(MofuQueryState.Ready(it)) }
        }.catch { error ->
            if (error is CancellationException || error !is Exception) throw error
            emit(MofuQueryState.Failed(error))
        }
    }
    return states.collectAsStateWithLifecycle(initialValue = MofuQueryState.Loading)
}

/** Null for a local-only scope. Reading this state starts no network activity. */
@Composable
fun MofuScope.syncStatusAsState(): State<SyncStatus?> =
    key(actor) {
        actor?.status?.collectAsStateWithLifecycle() ?: remember { mutableStateOf(null) }
    }

/** Opt in to foreground sync. Use once at the screen or navigation owner,
 * supplying a custom hold for a partition when needed. */
@Composable
fun MofuScope.HoldSync(
    vararg inputs: Any?,
    onFailure: (Exception) -> Unit,
    run: suspend MofuScope.() -> Unit = { hold() },
) {
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    key(database, kind, id, actor, inputs.toList()) {
        val failure by rememberUpdatedState(onFailure)
        val action by rememberUpdatedState(run)
        LaunchedEffect(lifecycle) {
            lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
                try {
                    action(this@HoldSync)
                } catch (error: CancellationException) {
                    throw error
                } catch (error: Exception) {
                    failure(error)
                }
            }
        }
    }
}
