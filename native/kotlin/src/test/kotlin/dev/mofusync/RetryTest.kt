package dev.mofusync

import dev.mofusync.notes.*
import java.util.UUID
import java.util.concurrent.atomic.AtomicInteger
import kotlin.test.*
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.first
import org.junit.Assume.assumeTrue

class RetryTest {
    private val server = System.getenv("MOFU_RETRY_SERVER")

    @Test
    fun retryDelayFromHeader() {
        assertEquals(3000L, retryDelay(" 3 "))
        assertEquals(12000L, retryDelay("Thu, 01 Jan 1970 00:00:12 GMT", 0))
        assertEquals(0L, retryDelay("bad date"))
        assertEquals(0L, retryDelay("-3"))
        assertEquals(Int.MAX_VALUE.toLong(), retryDelay("999999999999999999999999"))
    }

    @Test
    fun lostReceipt() = runBlocking {
        assumeTrue(server != null)
        val id = UUID.randomUUID().toString()
        val calls = AtomicInteger()
        MofuDatabase.open(Sync.schema, identity = "demo").use { db ->
            val home =
                MofuClient(db, server!!) {
                        if (calls.incrementAndGet() == 2) "lose-reply" else "local-test"
                    }
                    .notebook(id)
            home.insertNotes("one", "Offline", views = 2)
            home.sync()
            assertTrue(calls.get() >= 3)
            assertTrue(checkNotNull(home.actor).pending().isEmpty)
            assertTrue(db.failures().first().isEmpty())
        }
        MofuDatabase.open(Sync.schema, identity = "demo").use { db ->
            val copy = MofuClient(db, server!!) { "local-test" }.notebook(id)
            copy.sync()
            assertEquals(2L, copy.from(Notes).first()?.views)
        }
    }

    @Test
    fun heldActorWaitsForServer() = runBlocking {
        assumeTrue(server != null)
        val calls = AtomicInteger()
        MofuDatabase.open(Sync.schema, identity = "demo").use { db ->
            val home =
                MofuClient(db, server!!) {
                        if (calls.incrementAndGet() == 1) "short-delay" else "local-test"
                    }
                    .notebook(UUID.randomUUID().toString())
            home.insertNotes("one", "Offline")
            val started = System.nanoTime()
            val hold = launch { home.hold() }
            withTimeout(10_000) { checkNotNull(home.actor).watchPending().first { it.isEmpty } }
            assertTrue(System.nanoTime() - started >= 1_000_000_000)
            hold.cancelAndJoin()
        }
    }

    @Test
    fun retryLimits() = runBlocking {
        assumeTrue(server != null)
        MofuDatabase.open(Sync.schema, identity = "demo").use { db ->
            val calls = AtomicInteger()
            fun home(token: String): MofuScope =
                MofuClient(db, server!!) {
                        calls.incrementAndGet()
                        token
                    }
                    .notebook(UUID.randomUUID().toString())

            for (retries in 0..1) {
                calls.set(0)
                val error = assertFailsWith<SyncHttpException> { home("transient").sync(retries) }
                assertEquals(500, error.code)
                assertEquals("0123456789abcdef-NRT", error.requestID)
                assertFalse(error.message!!.contains("private"))
                assertEquals(retries + 1, calls.get())
            }
            calls.set(0)
            val error = assertFailsWith<SyncHttpException> { home("wait").sync(2) }
            assertEquals(503, error.code)
            assertEquals("120", error.retryAfter)
            assertNull(error.requestID)
            assertEquals(1, calls.get())
            calls.set(0)
            assertFailsWith<SyncException> { home("denied").sync(2) }
            assertEquals(1, calls.get())
        }
    }
}
