package dev.mofusync.notes

import dev.mofusync.*
import java.io.File
import java.util.UUID
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.produceIn
import kotlinx.coroutines.runBlocking
import org.junit.Assume.assumeTrue

class NotebookTest {
    @Test
    fun notebookWalkthrough() = runBlocking {
        val url = System.getenv("MOFU_TEST_SERVER")
        assumeTrue(url != null)
        val server = checkNotNull(url)
        val name = UUID.randomUUID().toString()
        val file: File? = null
        val token: suspend () -> String? = { System.getenv("MOFU_TEST_TOKEN") ?: "local-test" }

        System.getenv("MOFU_ADOPT_ROOM")?.let { room ->
            val path = File(checkNotNull(System.getenv("MOFU_ADOPT_DB")))
            System.getenv("MOFU_ADOPT_LOCAL")?.let { baseline ->
                val local = MofuSchema(File(baseline).readText())
                MofuDatabase.open(local, path).use { existing ->
                    assertEquals(emptyList(), existing.delivery().actors)
                    assertEquals(emptyList(), existing.failures().first())
                    MofuDatabase.shared(local, path).use { widget ->
                        assertEquals(2, widget.read("SELECT title FROM notes").size)
                    }
                    existing.execute("UPDATE notes SET title = title")
                }
                return@runBlocking
            }
            MofuDatabase.open(Sync.schema, path, identity = "demo").use { existing ->
                val shared = MofuClient(existing, server, token = token).notebook(room)
                assertEquals(2L, existing.from(Notes).count())
                assertEquals(0L, shared.from(Notes).count())
                existing.execute(
                    "UPDATE notes SET notebook = ? WHERE id = ? AND notebook IS NULL",
                    listOf(room, "chosen"),
                )
                shared.sync()
            }
        }

        MofuDatabase.open(Sync.schema, file, identity = "demo").use { db ->
            val home = MofuClient(db, server, token = token).notebook(name)
            val query = home.from(Notes).orderBy(Notes.title.asc())
            val updates = query.watch()
            assertEquals(emptyList(), updates.first())

            home.insertNotes("first", "Coffee")
            home.from(Notes).where(Notes.id eq "first").update(Notes.views.add(1))
            assertEquals(1L, updates.first().single().views)
            home.sync()
        }

        MofuDatabase.open(Sync.schema, identity = "demo").use { reader ->
            val other = MofuClient(reader, server, token = token).notebook(name)
            other.sync()
            assertEquals(1L, other.from(Notes).first()?.views)
        }
    }
}

class LocalNotebookTest {
    @Test
    fun watchLocalNotebook() = runBlocking {
        MofuDatabase.open(Sync.schema).use { db ->
            val home = db.notebook("home")
            val query = home.from(Notes)
            val updates = query.watch().produceIn(this)
            assertEquals(emptyList(), updates.receive())

            home.insertNotes("a", "Coffee")
            val rows = updates.receive()
            assertEquals("Coffee", rows.single().title)
            updates.cancel()
        }
    }

    @Test
    fun validateNote() {
        val input = Notes.input("a", "Tea").set(Notes.rating, 6.0)
        val problem = assertFailsWith<MofuValidationException> { input.validate() }
        assertEquals("rating", problem.issues.single().field)
        assertEquals("maximum", problem.issues.single().code)
    }

    @Test
    fun localNotebook() = runBlocking {
        MofuDatabase.open(Sync.schema).use { db ->
            val home = db.notebook("home")
            home.insertMany(listOf(
                Notes.input("a", "Coffee").set(Notes.draft, "Buy filters"),
                Notes.input("b", "Tea"),
            ))
            val saved = home.upsert(Notes.input("a", "Espresso"))
            assertEquals("Buy filters", saved.draft)
            val changed = home.from(Notes).where(Notes.id eq "a").updateReturning(Notes.views.add(1))
            assertEquals(1, changed.single().views)
            val note = home.find(Notes.key("a"))
            assertEquals("Espresso", note?.title)
        }
    }
}

class CheckedSqlTest {
    @Test
    fun queryAndWrite() = runBlocking {
        MofuDatabase.open(Sync.schema).use { db ->
            val home = db.notebook("home")
            val away = db.notebook("away")
            home.insert(Notes.input("tea", "Tea"))
            away.insert(Comments.input("outside", "tea", "Private"))

            val request = Queries.noteStats(minimum = 0, limit = 5)
            val updates = home.watch(request).produceIn(this)
            assertEquals(0, updates.receive().size)
            home.insert(Comments.input("one", "tea", "Hello"))
            assertEquals(1L, updates.receive().single().replies)
            updates.cancel()
            val stats = home.fetch(request)
            assertEquals("Tea", stats.single().title)

            val thread = home.from(Notes).includeMany(Comments.noteRelation).first()
            assertEquals(listOf("one"), thread?.children?.map { it.id })
            val outside = away.from(Comments).include(Comments.noteRelation).first()
            assertEquals(Related.Unavailable("tea"), outside?.related)

            assertEquals(1, home.fetch(Queries.byTitle(term = null)).size)
            assertEquals(0, home.fetch(Queries.byTitle(term = "Coffee")).size)
            val selectionIDs = mutableListOf("tea", "cake")
            val selected = Queries.pickedNotes(selectionIDs, minimum = 0, maximum = 5)
            selectionIDs.clear()
            assertEquals(listOf("Tea"), home.fetch(selected).map { it.title })
            assertEquals(0, home.fetch(Queries.pickedNotes(selectionIDs, 0, 5)).size)

            val buckets = home.fetch(Queries.viewBuckets(through = 2))
            assertEquals(listOf(1L, 0L, 0L), buckets.map { it.total })
            assertFailsWith<IllegalArgumentException> { db.fetch(request) }
            assertFailsWith<IllegalArgumentException> { home.fetch(Queries.settings()) }
            db.write(Queries.savePreference(1, "light"))
            val saved = db.write(Queries.savePreference(1, "dark"))
            assertEquals("dark", saved.single().value)
            assertEquals("dark", db.fetch(Queries.settings()).single().value)
            db.write(Queries.removePreference(1))
            assertEquals(0, db.fetch(Queries.settings()).size)

            val other = db.notebook("HOME")
            other.insert(Notes.input("milk", "Milk"))
            db.insert(Notes.input("draft", "Private"))
            val ids = listOf("milk", "draft", "tea")
            val mark = Queries.markNotes(starred = true, ids = ids)
            assertFailsWith<IllegalArgumentException> { db.write(mark) }
            val marked = home.write(mark)
            assertEquals("tea", marked.single().id)
            assertEquals(true, marked.single().starred)
            home.write(Queries.deleteNotes(ids))
            assertEquals(null, home.find(Notes.key("tea")))
            assertEquals(false, other.find(Notes.key("milk"))?.starred)
            assertEquals(false, db.find(Notes.key("draft"))?.starred)
        }
    }
}

class ProjectionTest {
    @Test
    fun groupedNotes() = runBlocking<Unit> {
        MofuDatabase.open(Sync.schema).use { db ->
            val home = db.notebook("home")
            val grouped = home.from(Notes)
                .select(Notes.starred, Notes.views.sum(), Notes.rating.avg())
                .groupBy(Notes.starred)
                .orderBy(Notes.views.sum().desc())
            val updates = grouped.watch().produceIn(this)
            assertEquals(0, updates.receive().size)
            val empty = home.from(Notes).select(countRows(), Notes.views.sum(), Notes.rating.max()).first()
            assertEquals(Triple(0L, null, null), empty)
            home.insertMany(listOf(
                Notes.input("a", "Tea").set(Notes.views, 3).set(Notes.starred, true).set(Notes.rating, 2.0),
                Notes.input("b", "Milk").set(Notes.views, 1),
                Notes.input("c", "Tea").set(Notes.views, 5).set(Notes.starred, true).set(Notes.rating, 4.0),
            ))
            assertEquals(listOf(Triple(true, 8L, 3.0), Triple(false, 1L, null)), updates.receive())
            updates.cancel()
            val titles = home.from(Notes).orderBy(Notes.title.asc()).select(Notes.title).limit(2).all()
            assertEquals(listOf("Milk", "Tea"), titles)
            val stats = home.fetch {
                first(from(Notes).select(Notes.title.countDistinct(), Notes.rating.count(), Notes.title.min()))
            }
            assertEquals(Triple(2L, 2L, "Milk"), stats)
            assertFailsWith<IllegalArgumentException> {
                home.from(Notes).select(Notes.title, Notes.views.sum()).all()
            }
        }
    }
}

class ResultEqualityTest {
    @Test
    fun compareGeneratedBlobsByContent() = runBlocking {
        MofuDatabase.open(Sync.schema).use { db ->
            val home = db.notebook("home")
            home.insertNotes("one", "Tea", preview = byteArrayOf(0, -1))
            val query = home.from(Notes).where(Notes.id eq "one")
            val row = checkNotNull(query.first())
            assertEquals(row, query.first())
            assertEquals(row.hashCode(), query.first().hashCode())

            val selection = Queries.pickedNotes(listOf("one"), 0, 5)
            val results = home.watch(selection).produceIn(this)
            val first = results.receive()
            query.update(Notes.draft.set("local"))
            assertEquals(first, home.fetch(selection))
            assertEquals(first.hashCode(), home.fetch(selection).hashCode())
            query.update(Notes.preview.set(byteArrayOf(1, 2)))
            val changed = results.receive().single()
            assertEquals(listOf<Byte>(1, 2), changed.preview?.toList())
            results.cancel()
        }
    }
}
