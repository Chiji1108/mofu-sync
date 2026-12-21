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

            assertEquals(1, home.fetch(Queries.byTitle(term = null)).size)
            assertEquals(0, home.fetch(Queries.byTitle(term = "Coffee")).size)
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
        }
    }
}
