package dev.mofusync

import dev.mofusync.notes.*
import java.util.UUID
import kotlin.io.path.createTempDirectory
import kotlin.test.*
import kotlin.time.Duration.Companion.minutes
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*
import org.junit.Assume.assumeTrue

class SyncTest {
    @Test
    fun scopedWritesCannotReplaceAnotherNotebook() = runBlocking {
        MofuDatabase.open(Sync.schema).use { db ->
            db.execute(
                """CREATE TEMP TABLE comments(
                    id TEXT PRIMARY KEY ON CONFLICT REPLACE, note TEXT,
                    body TEXT UNIQUE ON CONFLICT REPLACE, notebook TEXT)"""
            )
            val home = db.notebook("home")
            val other = db.notebook("HOME")
            other.insertComments("A", "n", "keep")
            home.insert(Comments.input("a", "n", "first"))
            assertFails { home.insertComments("A", "n", "taken") }
            assertFails { home.upsert(Comments.input("b", "n", "keep")) }
            assertFails { home.from(Comments).where(Comments.id eq "a").update(Comments.body.set("keep")) }
            assertEquals("first", home.from(Comments).all().single().body)
            assertEquals("keep", other.from(Comments).all().single().body)
        }
    }

    @Test
    fun pagesUseExactPartitionIdsOnLegacyColumns() = runBlocking {
        MofuDatabase.open(Sync.schema).use { db ->
            db.execute("CREATE TEMP TABLE comments(id TEXT, note TEXT COLLATE NOCASE, body TEXT, notebook TEXT)")
            db.execute("INSERT INTO comments VALUES('1','Room','Upper','home'),('2','room','Lower','home')")
            val page = db.notebook("home").from(Comments).page(1, "room")
            assertEquals("Lower", page.rows.single().body)
            assertFalse(page.hasMoreLocal)
        }
    }

    private val base = System.getenv("MOFU_TEST_SERVER")
    private val space = "team/東京 " + UUID.randomUUID()

    private fun MofuDatabase.actor(
        token: String = System.getenv("MOFU_TEST_TOKEN") ?: "local-test"
    ) = MofuClient(this, base!!) { token }.actor(Sync.notebook, space)

    private fun pair(test: suspend (MofuDatabase, MofuDatabase) -> Unit) = runBlocking {
        assumeTrue(base != null)
        withTimeout(60_000) {
            MofuDatabase.open(Sync.schema, identity = "demo").use { a ->
                MofuDatabase.open(Sync.schema, identity = "demo").use { b -> test(a, b) }
            }
        }
    }

    @Test
    fun rejectedUploadIsLocalAndRecoverable() = pair { db, _ ->
        val actor = db.actor()
        val scope = db.notebook(space)
        assertFails {
            scope.write {
                createAttachment(byteArrayOf(1))
                error("rollback")
            }
        }
        assertTrue(scope.uploads().isEmpty())
        val bytes = byteArrayOf(0, -1, 3)
        val file = scope.write { createAttachment(bytes) }
        assertEquals(0L, scope.watchUploads().first().single().sent)
        assertFalse(scope.evictAttachment(file))
        assertEquals(1L, scope.delivery().uploads)
        assertNull(db.notebook("other").localAttachment(file))
        assertEquals(
            AttachmentFailure.EXCEEDS_LIMIT,
            assertFailsWith<AttachmentException> { scope.localAttachment(file, 2) }.failure,
        )
        assertFailsWith<PendingChanges> { actor.removeFromDevice() }
        actor.waitForPendingWrites()
        assertEquals(MofuUpload.Rejection.TOO_LARGE, scope.uploads().single().rejected)
        assertEquals(1L, db.delivery().rejectedUploads)
        assertFalse(db.delivery().needsSync)
        assertContentEquals(bytes, scope.localAttachment(file))
        assertTrue(scope.evictAttachment(file))
        actor.removeFromDevice()
        assertTrue(db.read("SELECT * FROM mofu_file_chunks").isEmpty())
    }

    @Test
    fun flushWithoutOpeningScreens() = pair { db, _ ->
        val a = db.notebook("a/東京/$space")
        val b = db.notebook("b/$space")
        a.insertNotes("a", "Share")
        b.insertNotes("b", "")
        val summary = db.watchDelivery().first()
        assertEquals(2L, summary.writes)
        assertEquals(listOf(a.id, b.id), summary.actors.map { it.id })
        assertEquals(1L, b.delivery().writes)
        var expired = true
        val client =
            MofuClient(db, base!!) {
                if (expired) {
                    expired = false
                    null
                } else System.getenv("MOFU_TEST_TOKEN") ?: "local-test"
            }
        val results = client.syncPending()
        assertEquals(2, results.size)
        assertEquals(SyncStatus.NOT_SIGNED_IN, (results.first().error as SyncException).status)
        assertNull(results.last().error)
        assertTrue(a.delivery().needsSync)
        assertEquals(1L, b.delivery().failures)
        assertEquals(listOf(a.id), client.syncPending().map { it.actor.id })
        assertTrue(client.syncPending().isEmpty())
        assertFalse(db.delivery().needsSync)
        assertEquals(1L, db.delivery().failures)
    }

    @Test
    fun sharedPageRecoversAfterOfflineOpen() = pair { db, sender ->
        sender.notebook(space).insertComments("message", "thread", "offline")
        sender.actor().sync()
        val calls = java.util.concurrent.atomic.AtomicInteger()
        val home =
            MofuClient(db, base!!) {
                    if (calls.incrementAndGet() == 1) throw java.io.IOException("offline")
                    System.getenv("MOFU_TEST_TOKEN") ?: "local-test"
                }
                .notebook(space)
        val thread = home.partition(Comments, "thread")
        val actor = checkNotNull(home.actor)
        coroutineScope {
            val one = launch { thread.hold(5.minutes) }
            withTimeout(10_000) {
                home.from(Comments).watch().first { it.singleOrNull()?.id == "message" }
            }
            val before = calls.get()
            assertTrue(before >= 3)
            val two = launch { thread.hold(5.minutes) }
            delay(200)
            assertEquals(before, calls.get())
            one.cancelAndJoin()
            home.insertNotes("a", "still live")
            withTimeout(10_000) { actor.watchPending().first { it.isEmpty } }
            two.cancelAndJoin()
        }
        sender.actor().sync()
        assertEquals("still live", sender.from(Notes).first()?.title)
        delay(100)
        val stopped = calls.get()
        home.insertNotes("b", "queue for later")
        delay(200)
        assertEquals(stopped, calls.get())
        assertEquals(1L, actor.pending().count)
        assertFails { db.notebook("\uD800") }
    }

    @Test
    fun realtime() = pair { a, b ->
        val first = a.actor()
        val second = b.actor()
        withTimeout(10_000) {
            val hold = launch { first.hold(5.minutes, realtime = true) }
            repeat(2) { i ->
                b.insert(Notes, NotesRow(i.toString(), "new", notebook = space))
                second.sync()
                a.from(Notes).watch().first { it.size == i + 1 }
            }
            a.from(Notes).where(Notes.id eq "0").update(Notes.views.add(1))
            first.watchPending().first { it.isEmpty }
            hold.cancelAndJoin()
        }
    }

    @Test
    fun localConstraintStopsSyncUntilRepaired() = pair { sender, receiver ->
        sender.insert(Notes, NotesRow("remote", "Tea", notebook = space))
        sender.actor().sync()
        receiver.execute("CREATE UNIQUE INDEX one_title ON notes(title)")
        receiver.execute("INSERT INTO notes(id,title,draft) VALUES('local','Tea','private')")
        val actor = receiver.actor()
        val failure = assertFailsWith<SyncException> { actor.hold(5.minutes) }
        assertEquals(SyncStatus.LOCAL_CONFLICT, failure.status)
        assertEquals(failure.status, actor.status.value)
        assertEquals("private", receiver.from(Notes).all().single().draft)
        receiver.execute("UPDATE notes SET title='Coffee' WHERE id='local'")
        actor.sync()
        assertEquals(2, receiver.from(Notes).all().size)
        assertEquals(SyncStatus.SYNCED, actor.status.value)
    }

    @Test
    fun httpOnly() = pair { a, b ->
        val first = a.actor()
        val second = b.actor()
        val tea = MofuElement.Text("tea")
        val green = MofuElement.Text("green")
        val yes = MofuScalar.Truth(true)
        val no = MofuScalar.Truth(false)
        a.insert(
            Notes,
            NotesRow(
                "key",
                "coffee",
                views = 1,
                tags = listOf(tea, MofuElement.Integer(3)),
                attributes = mapOf("a" to no),
                preview = byteArrayOf(0, -1),
                draft = "private",
                notebook = space,
            ),
        )
        assertEquals(1L, first.pending().count)
        first.sync()
        assertTrue(first.pending().isEmpty)
        second.sync()
        val row = b.from(Notes).all().single()
        assertEquals("coffee", row.title)
        assertNull(row.draft)
        assertContentEquals(byteArrayOf(0, -1), row.preview)
        val qa = a.from(Notes).where(Notes.id eq "key")
        val qb = b.from(Notes).where(Notes.id eq "key")
        qa.update(
            Notes.views.add(4),
            Notes.tags.set(listOf(tea, green)),
            Notes.attributes.set(mapOf("b" to yes)),
        )
        qb.update(
            Notes.views.add(2),
            Notes.preview.set(null),
            Notes.attributes.set(mapOf("a" to no, "c" to MofuScalar.Null)),
        )
        second.sync()
        first.sync()
        second.sync()
        val result = qb.all().single()
        assertEquals(mapOf("c" to MofuScalar.Null, "b" to yes), result.attributes)
        assertEquals(listOf(tea, green), result.tags)
        assertEquals(7L, result.views)
        assertNull(result.preview)
        assertEquals("private", qa.first()?.draft)
        a.atomic(Sync.notebook, space) {
            update(qa, Notes.title.set(""))
            insert(Notes, NotesRow("also", "rolled back", notebook = space))
        }
        first.sync()
        assertEquals("coffee", a.from(Notes).all().single().title)
        val failures = a.failures().first()
        assertEquals(2, failures.size)
        assertTrue(failures.all { it.failure == Failure.REJECTED })
        first.removeFromDevice()
        assertEquals(0L, qa.count())
        first.sync()
        assertEquals(1L, qa.count())
    }

    @Test
    fun widgetAndRestart() = runBlocking {
        assumeTrue(base != null)
        val folder = createTempDirectory("mofu").toFile()
        val file = folder.resolve("shared.sqlite")
        try {
            MofuDatabase.open(Sync.schema, file, "demo").use { app ->
                val offline = app.actor("bad")
                MofuDatabase.shared(Sync.schema, file, "demo", readOnly = false).use { widget ->
                    widget.insert(Notes, NotesRow("a", "from widget", notebook = space))
                }
                assertFailsWith<SyncException> { offline.sync() }
                assertEquals(SyncStatus.NOT_SIGNED_IN, offline.status.value)
                assertFailsWith<PendingChanges> { offline.removeFromDevice() }
            }
            MofuDatabase.open(Sync.schema, file, "demo").use { app ->
                val actor = app.actor()
                val job = launch { actor.hold(1.minutes) }
                withTimeout(10_000) {
                    actor.status.first { it == SyncStatus.SYNCED }
                    MofuDatabase.shared(Sync.schema, file, "demo", readOnly = false).use { widget ->
                        widget.from(Notes).where(Notes.id eq "a").update(Notes.views.add(1))
                    }
                    actor.watchPending().first { it.isEmpty }
                }
                job.cancelAndJoin()
            }
            MofuDatabase.open(Sync.schema, identity = "demo").use { peer ->
                peer.actor().sync()
                val row = peer.from(Notes).all().single()
                assertEquals("from widget", row.title)
                assertEquals(1L, row.views)
            }
        } finally {
            folder.deleteRecursively()
        }
    }

    @Test
    fun partitions() = pair { a, b ->
        val first = a.actor()
        val second = b.actor()
        a.write {
            repeat(54) { insert(Comments, CommentsRow("$it", "topic", "body $it", space)) }
            insert(Reactions, ReactionsRow("0", "alice", "a", space))
        }
        first.sync()
        second.sync()
        assertEquals(0L, b.from(Comments).count())
        val thread = second.partition(Comments, "topic")
        val comments = b.notebook(space).from(Comments)
        assertEquals(Coverage.NOT_LOADED, comments.page(50, "topic").coverage)
        thread.loadNewest()
        val newest = comments.watchPage(50, "topic").first()
        assertEquals(Coverage.PARTIAL, newest.coverage)
        assertFalse(newest.hasMoreLocal)
        assertEquals("53", newest.rows.first().id)
        assertTrue(comments.page(10, "topic").hasMoreLocal)
        assertTrue(comments.page(10, "coffee").rows.isEmpty())
        assertEquals(50L, b.from(Comments).count())
        second.loadRows(Comments, listOf(Comments.key("0"), Comments.key("none")))
        assertEquals(1L, b.from(Reactions).count())
        thread.loadOlder()
        val complete = comments.page(50, "topic")
        assertEquals(Coverage.COMPLETE, complete.coverage)
        assertTrue(complete.hasMoreLocal)
        assertEquals(54L, b.from(Comments).count())
        assertEquals(1, thread.ranges().size)
        a.insert(Comments, CommentsRow("new", "topic", "later", space))
        first.sync()
        second.sync()
        assertEquals(55L, b.from(Comments).count())
        b.notebook(space).insertComments("unsent", "topic", "offline")
        assertEquals("unsent", comments.page(50, "topic").rows.first().id)
    }

    @Test
    fun recordDelivery() = pair { a, _ ->
        val actor = a.actor()
        val scope = a.notebook(space)
        val key = Notes.key("one")
        scope.insert(Notes, NotesRow("one", ""))
        assertEquals(1L, scope.status(Notes, key).pending)
        actor.sync()
        val issue = scope.watchStatus(Notes, key).first().failures.single()
        assertEquals(Failure.REJECTED, issue.failure)
        assertEquals("Give this note a title", issue.reason)
        assertTrue(scope.status(Notes, Notes.key("two")).failures.isEmpty())
        assertFails { a.notebook("other").resolve(issue) }
        assertFails { scope.resolve(issue) { error("undo") } }
        assertTrue(scope.resolve(issue) { insert(Notes, NotesRow("one", "Corrected")) })
        assertFalse(scope.resolve(issue) { error("duplicate") })
        actor.sync()
        assertTrue(scope.status(Notes, key).isConfirmed)
        assertEquals("Corrected", scope.from(Notes).first()?.title)
    }
}
