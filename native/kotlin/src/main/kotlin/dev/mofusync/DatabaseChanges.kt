package dev.mofusync

import java.io.Closeable
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*

/**
 * One external commit monitor per open connection. The sender, typed queries and raw SQL requests
 * use the same data_version sample. Local commits notify subscribers immediately, including
 * in-memory databases.
 */
internal class DatabaseChanges(
    private val lock: Any,
    private val dataVersion: (() -> Long)?,
    private val periodMillis: Long = 500,
) : Closeable {
    private class Notice(val error: Exception? = null)

    private val notices = MutableStateFlow<Notice?>(Notice())
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var monitor: Job? = null
    private var subscribers = 0

    // Called under the database lock after a successful commit.
    fun changed() {
        if (notices.value != null) notices.value = Notice()
    }

    private fun start(sample: () -> Long) {
        // Sample under the same lock as registration. A writer racing the
        // first snapshot is visible either in the snapshot or at the next tick.
        var last = sample()
        monitor = scope.launch {
            while (isActive) {
                delay(periodMillis)
                synchronized(lock) {
                    if (!isActive) return@launch
                    val current =
                        try {
                            sample()
                        } catch (error: Exception) {
                            notices.value = Notice(error)
                            return@launch
                        }
                    if (current != last) {
                        last = current
                        changed()
                    }
                }
            }
        }
    }

    fun listen(): Flow<Unit> = flow {
        synchronized(lock) {
            if (notices.value == null) return@flow
            if (subscribers == 0) {
                if (notices.value?.error != null) changed()
                dataVersion?.let { start(it) }
            }
            subscribers++
        }
        try {
            notices
                .takeWhile { it != null }
                .collect { notice ->
                    notice?.error?.let { throw it }
                    emit(Unit)
                }
        } finally {
            synchronized(lock) {
                if (--subscribers == 0) {
                    monitor?.cancel()
                    monitor = null
                }
            }
        }
    }
        .flowOn(Dispatchers.IO)
        .conflate()

    override fun close() =
        synchronized(lock) {
            notices.value = null
            scope.cancel()
        }
}
