package dev.mofusync

import dev.mofusync.notes.*
import java.io.IOException
import kotlin.io.path.createTempDirectory
import kotlin.test.*
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*

class StoreTest {
    @Test
    fun guardedReplica() = runBlocking {
        val dir = createTempDirectory("mofu").toFile()
        try {
            val source = dir.resolve("one.sqlite")
            val copy = dir.resolve("copy.sqlite")
            val identity = "SELECT client FROM mofu_client"
            val (before, attachment) =
                MofuDatabase.open(Sync.schema, source, "me").use { db ->
                    db.notebook("one").insertNotes("a", "First")
                    db.notebook("two").insertNotes("b", "Second")
                    db.insert(Preferences, PreferencesRow(4, "only here"))
                    db.read(identity).single().text("client") to
                        db.notebook("files").write { createAttachment(byteArrayOf(0, -1)) }
                }
            source.copyTo(copy)
            assertFailsWith<ReplicaChanged> { MofuDatabase.open(Sync.schema, copy) }
            assertFailsWith<ReplicaChanged> {
                MofuDatabase.shared(Sync.schema, copy, readOnly = false)
            }
            assertFailsWith<DifferentAccount> {
                MofuDatabase.open(Sync.schema, copy, "other", recoverCopy = true)
            }
            val wrong = dir.resolve("copy.sqlite.mofu-replica")
            assertFalse(wrong.exists())
            wrong.writeText("invalid")
            assertFailsWith<IOException> {
                MofuDatabase.open(Sync.schema, copy, "me", recoverCopy = true)
            }
            assertEquals("invalid", wrong.readText())
            val marker = dir.resolve("no-backup")
            val after =
                MofuDatabase.open(Sync.schema, copy, "me", markerFile = marker, recoverCopy = true)
                    .use { db ->
                        assertTrue(db.read("SELECT seq FROM mofu_outbox").isEmpty())
                        assertEquals(
                            listOf(Failure.UNKNOWN, Failure.UNKNOWN),
                            db.failures().first().map { it.failure },
                        )
                        assertEquals("only here", db.from(Preferences).first()?.value)
                        val files = db.notebook("files")
                        assertEquals(
                            MofuUpload.Rejection.RESTORED,
                            files.uploads().single().rejected,
                        )
                        assertContentEquals(byteArrayOf(0, -1), files.localAttachment(attachment))
                        assertFalse(db.delivery().needsSync)
                        db.notebook("one").insertNotes("c", "After recovery")
                        db.read(identity).single().text("client")
                    }
            assertNotEquals(before, after)
            assertFailsWith<ReplicaChanged> {
                MofuDatabase.open(
                    Sync.schema,
                    copy,
                    markerFile = dir.resolve("one.sqlite.mofu-replica"),
                )
            }
            MofuDatabase.shared(Sync.schema, copy, "me", markerFile = marker).use { db ->
                assertEquals(after, db.read(identity).single().text("client"))
                assertEquals(1, db.read("SELECT seq FROM mofu_outbox").size)
                assertEquals("After recovery", db.from(Notes).first()?.title)
            }
        } finally {
            dir.deleteRecursively()
        }
    }

    @Test
    fun transactionBoundaries() = runBlocking {
        MofuDatabase.open(Sync.schema).use { db ->
            val insert = "INSERT INTO notes(id,title,notebook) VALUES ('a','don''t; commit','home')"
            for (command in
                listOf(
                    "/* early */ END",
                    "-- comment\n COMMIT",
                    "ROLLBACK",
                    "SAVEPOINT a",
                    "ATTACH ':memory:' AS other",
                    "PRAGMA query_only=OFF",
                    "SELECT ';'; COMMIT",
                )) {
                assertFails { db.read(command) }
                assertFails {
                    db.atomic(Sync.notebook, "home") {
                        execute(insert)
                        execute(command)
                    }
                }
                assertEquals(0L, db.from(Notes).count())
                assertTrue(db.read("SELECT * FROM mofu_outbox").isEmpty())
            }
            assertFails {
                db.write {
                    execute(insert)
                    assertFails { execute(insert.replace("INSERT", "INSERT OR ROLLBACK")) }
                    execute(insert)
                }
            }
            assertEquals(0L, db.from(Notes).count())
            assertEquals(10, db.read("PRAGMA table_info(notes)").size)
            db.execute(insert)
            assertEquals(1L, db.from(Notes).count())
        }
    }

    @Test
    fun localCommitAndWidget() = runBlocking {
        val folder = createTempDirectory("mofu").toFile()
        val file = folder.resolve("shared.sqlite")
        try {
            MofuDatabase.open(Sync.schema, file, "demo").use { db ->
                for (url in
                    listOf(
                        "http://service.test",
                        "https://user@service.test",
                        "https://app.test/sync?who",
                        "https://app.test/#who",
                    )) {
                    assertFailsWith<IllegalArgumentException> { MofuClient(db, url) { "token" } }
                }
                for (id in listOf("", ".", "..", "a\u0000b", "\ud800")) {
                    assertFails { db.atomic(Sync.notebook, id) { fail("invalid actor id") } }
                }
                val q = db.from(Notes).where((Notes.title.like("n%")) and (Notes.starred eq true))
                val stream =
                    async(start = CoroutineStart.UNDISPATCHED) {
                        withTimeout(5000) {
                            q.orderBy(Notes.title.asc()).watch().first { it.size == 2 }
                        }
                    }
                db.write {
                    insert(
                        Notes,
                        NotesRow("a", "new", true, preview = byteArrayOf(0, -1), notebook = "one"),
                    )
                    insert(
                        Notes,
                        NotesRow("b", "next", true, tags = listOf(MofuElement.Integer(1))),
                    )
                }
                val rows = stream.await()
                assertEquals(listOf("a", "b"), rows.map { it.id })
                assertContentEquals(byteArrayOf(0, -1), rows[0].preview)
                assertFailsWith<DifferentAccount> { MofuDatabase.open(Sync.schema, file, "other") }
                assertFails {
                    db.atomic(Sync.notebook, "one") {
                        delete(q)
                        insert(Notes, NotesRow("c", "wrong", notebook = "two"))
                    }
                }
                assertEquals(2, q.count())
                MofuDatabase.shared(Sync.schema, file, "demo").use { widget ->
                    assertEquals("new", widget.from(Notes).where(Notes.id eq "a").first()?.title)
                    assertFails { widget.execute("DELETE FROM notes") }
                }
                val changed = async {
                    withTimeout(5000) { q.watch().first { rows -> rows.any { it.views == 1L } } }
                }
                MofuDatabase.shared(Sync.schema, file, "demo", readOnly = false).use { widget ->
                    widget
                        .from(Notes)
                        .where(Notes.id eq "a")
                        .update(Notes.views.add(1), Notes.draft.set("own"))
                }
                assertEquals(2, changed.await().size)
                assertEquals(2, db.read("SELECT * FROM mofu_outbox").size)
            }
            MofuDatabase.open(Sync.schema, file, "demo").use {
                assertEquals(1L, it.from(Notes).where(Notes.id eq "a").first()?.views)
            }
        } finally {
            folder.deleteRecursively()
        }
    }
}
