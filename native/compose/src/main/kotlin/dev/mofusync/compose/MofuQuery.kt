package dev.mofusync.compose

import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.State
import androidx.compose.runtime.compositionLocalWithComputedDefaultOf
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
import dev.mofusync.MofuRequest
import dev.mofusync.MofuScope
import dev.mofusync.MofuStore
import dev.mofusync.SyncStatus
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

/** Local screens can use the same requests before and after choosing an actor. */
val LocalMofuStore = staticCompositionLocalOf<MofuStore> {
    error("Wrap this screen in MofuProvider(database) or MofuProvider(scope)")
}

/** Require an actor. A nested database provider must not inherit an outer account. */
val LocalMofuScope = compositionLocalWithComputedDefaultOf {
    LocalMofuStore.currentValue as? MofuScope
        ?: error("Wrap this screen in MofuProvider(scope) to read an actor")
}

// A new scope object for the same actor is common on recomposition. Keep its
// identity stable and use structural equality for the individual query inputs.
@Composable
private fun <T> MofuStore.keyed(inputs: List<Any?>, content: @Composable () -> T): T =
    if (this is MofuScope) key(database, kind, id, actor, inputs) { content() }
    else key(this, inputs) { content() }

/** Clear remembered screen state when the file, actor or network client changes. */
@Composable
fun MofuProvider(store: MofuStore, content: @Composable () -> Unit) {
    store.keyed(emptyList()) {
        val current = remember { store }
        CompositionLocalProvider(LocalMofuStore provides current, content = content)
    }
}

/**
 * Read a single local snapshot and repeat on relevant commits. Include every
 * input that changes the request in [inputs], e.g. queryAsState(day) { ... }.
 */
@Composable
fun <T> MofuStore.queryAsState(
    vararg inputs: Any?,
    request: MofuRequest<T>,
): State<MofuQueryState<T>> = flowAsState(*inputs) { watch(request) }

/** Use a generated Flow such as watchPage, a delivery status, or typed SQL. */
@Composable
fun <S : MofuStore, T> S.flowAsState(
    vararg inputs: Any?,
    source: S.() -> Flow<T>,
): State<MofuQueryState<T>> = keyed(inputs.toList()) { collectQuery { source() } }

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
