package dev.mofusync

import java.util.concurrent.atomic.AtomicInteger
import kotlin.test.*
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.*

class DatabaseChangesTest {
    @Test
    fun listenersShareTheBaselineAndReleaseTheMonitor() = runBlocking {
        withTimeout(5_000) {
            val lock = Any()
            val samples = AtomicInteger()
            val source = DatabaseChanges(lock, { samples.incrementAndGet().toLong() }, 60_000)
            val outputs = Channel<Int>(Channel.UNLIMITED)
            val readers = List(12) { n -> launch { source.listen().collect { outputs.send(n) } } }
            assertEquals(readers.indices.toSet(), readers.map { outputs.receive() }.toSet())
            assertEquals(1, samples.get())
            readers.drop(1).forEach { it.cancelAndJoin() }
            synchronized(lock) { source.changed() }
            assertEquals(0, outputs.receive())
            readers.first().cancelAndJoin()

            val final = launch { source.listen().collect { outputs.send(42) } }
            assertEquals(42, outputs.receive())
            assertEquals(2, samples.get())
            source.close()
            final.join()
            assertNull(source.listen().firstOrNull())
        }
    }

    @Test
    fun theLastCollectorCancelsPolling() = runBlocking {
        withTimeout(5_000) {
            val samples = AtomicInteger()
            DatabaseChanges(Any(), { samples.incrementAndGet().toLong() }, 10).use { source ->
                source.listen().take(2).collect()
                val stopped = samples.get()
                assertTrue(stopped >= 2)
                delay(80)
                assertEquals(stopped, samples.get())
            }
        }
    }
}
