package dev.mofusync

import dev.mofusync.notes.Sync
import java.util.UUID
import java.util.concurrent.atomic.AtomicInteger
import kotlin.test.*
import kotlinx.coroutines.*
import org.junit.Assume.assumeTrue

class CredentialTest {
    @Test
    fun invalidationReleasesTheProviderAndQueuedActors() = runBlocking {
        val entered = CompletableDeferred<Unit>()
        val cancelled = CompletableDeferred<Unit>()
        val calls = AtomicInteger()
        val token =
            SyncToken("https://example.invalid/credential", "demo") {
                if (calls.incrementAndGet() == 1) {
                    entered.complete(Unit)
                    try {
                        awaitCancellation()
                    } finally {
                        cancelled.complete(Unit)
                    }
                }
                null
            }
        withTimeout(5000) {
            val active = async { token() }
            entered.await()
            val queued = async(start = CoroutineStart.UNDISPATCHED) { token() }
            token.invalidate()
            assertNull(active.await())
            assertNull(queued.await())
            cancelled.await()
            assertEquals(1, calls.get())
            assertNull(token())
            assertEquals(2, calls.get())
        }
    }

    @Test
    fun sessionRenewal() = runBlocking {
        val base = System.getenv("MOFU_TEST_SERVER").orEmpty().removeSuffix("/sync")
        assumeTrue(base.startsWith("http://127.0.0.1:"))
        val endpoint = "$base/credential"
        val reads = AtomicInteger()
        val token =
            SyncToken(endpoint, "demo") {
                reads.incrementAndGet()
                "local-login"
            }
        MofuDatabase.open(Sync.schema, identity = "demo").use { db ->
            val client = MofuClient(db, "$base/protected", token = token)
            val a = client.actor(Sync.notebook, UUID.randomUUID().toString())
            val b = client.actor(Sync.notebook, UUID.randomUUID().toString())
            awaitAll(async { a.sync() }, async { b.sync() })
            assertEquals(1, reads.get())
            delay(4000)
            a.sync()
            assertEquals(2, reads.get())
            token.invalidate()
            b.sync()
            assertEquals(3, reads.get())
        }
        assertNull(SyncToken(endpoint, "other") { "local-login" }.invoke())
        assertNull(SyncToken(endpoint, "demo") { "ended" }.invoke())
        assertFailsWith<IllegalArgumentException> {
            SyncToken("http://example.test/login", "demo") { null }
        }
        Unit
    }
}
