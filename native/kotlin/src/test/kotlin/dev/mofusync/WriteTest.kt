package dev.mofusync

import dev.mofusync.notes.*
import kotlin.test.*
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*

class WriteTest {
    @Test
    fun scopedUpdatesKeepOmittedFields() = runBlocking {
        MofuDatabase.open(Sync.schema).use { db ->
            val home = db.notebook("home")
            val away = db.notebook("away")
            val key = Notes.key("one")
            val original = home.insert(Notes.input("one", "Tea").set(Notes.draft, "my draft").set(Notes.views, 3))
            assertEquals("home", original.notebook)
            assertEquals(original, db.find(key))
            assertNull(away.find(key))
            val result = home.upsert(Notes.input("one", "Coffee"))
            assertEquals(original.copy(title = "Coffee"), result)
            assertEquals(result, home.watch(key).first())
            assertEquals(result, home.upsert(Notes.input("one", "Coffee")))
            val note = home.from(Notes).where(Notes.id eq "one")
            assertTrue(note.updateReturning(Notes.views.add(0)).isEmpty())
            assertEquals(5, note.updateReturning(Notes.views.add(2)).single().views)
            val cleared = home.upsert(Notes.input("one", "Coffee").set(Notes.draft, null))
            assertNull(cleared.draft)
            assertEquals(5, cleared.views)
            assertFailsWith<IllegalArgumentException> { away.upsert(Notes.input("one", "Unsafe")) }
            assertEquals(cleared, home.find(key))
            assertEquals(listOf(cleared), note.deleteReturning())
            assertNull(home.find(key))
            val local = db.upsert(Preferences.input("system"))
            assertEquals(local, db.find(Preferences.key(1)))
        }
    }

    @Test
    fun bulkOrderAndRollback() = runBlocking {
        MofuDatabase.open(Sync.schema).use { db ->
            val home = db.notebook("home")
            val coffee = Notes.input("z", "Coffee")
            val tea = Notes.input("a", "Tea").set(Notes.draft, "local")
            assertFails { home.insertMany(listOf(coffee, tea, coffee)) }
            assertTrue(db.read("SELECT 1 FROM mofu_outbox").isEmpty())
            assertEquals(0, home.from(Notes).count())
            assertEquals(listOf("z", "a"), home.insertMany(listOf(coffee, tea)).map { it.id })
            val titles = home.atomic {
                val rows = upsertMany(listOf(tea, coffee, Notes.input("a", "Chai")))
                assertEquals("local", find(Notes.key("a"))?.draft)
                rows.map { it.title }
            }
            assertEquals(listOf("Tea", "Coffee", "Chai"), titles)
            assertEquals(3, db.read("SELECT 1 FROM mofu_outbox").size)
        }
    }

    @Test
    fun localRowIDs() = runBlocking {
        MofuDatabase.open(Sync.schema).use { db ->
            val first = db.insert(Preferences.input("light"))
            val saved = db.upsertMany(
                listOf(
                    Preferences.input("new"),
                    Preferences.input("dark").set(Preferences.id, first.id),
                    Preferences.input("zero").set(Preferences.id, 0L),
                ),
            )
            assertEquals(listOf(2L, 1L, 0L), saved.map { it.id })
            assertEquals("dark", db.find(Preferences.key(first.id))?.value)
        }
    }

    @Test
    fun formValidation() = runBlocking {
        val first = Preferences.input("🍵".repeat(50))
        val invalid = Preferences.input("🍵".repeat(49) + "e\u0301")
        first.validate()
        val issue = assertFailsWith<MofuValidationException> { invalid.validate() }.issues.single()
        assertEquals(MofuValidationIssue("preferences", "value", "maxLength", 50.0), issue)
        for (value in listOf("\u0000", "\udfff")) {
            val problem = assertFailsWith<MofuValidationException> { Preferences.input(value).validate() }
            assertEquals("unicode", problem.issues.single().code)
        }
        assertFailsWith<MofuValidationException> { MofuInput(Preferences).validate() }
        assertFailsWith<MofuValidationException> { Preferences.validate(Preferences.value.set("")) }
        Notes.input("one", "Tea").set(Notes.rating, null).validate()
        assertFailsWith<MofuValidationException> { Notes.validate(NotesRow("x", "Tea", rating = Double.NaN)) }
        MofuDatabase.open(Sync.schema).use { db ->
            assertFailsWith<MofuValidationException> { db.insertMany(listOf(first, invalid)) }
            assertEquals(0L, db.from(Preferences).count())
            val home = db.notebook("home")
            val row = home.insert(Notes.input("one", "Tea").set(Notes.rating, 5.0))
            assertFailsWith<MofuValidationException> {
                home.from(Notes).where(Notes.id eq "one").update(Notes.rating.set(5.1))
            }
            assertFailsWith<MofuValidationException> { home.insert(Notes, NotesRow("two", "Coffee", rating = -1.0)) }
            assertEquals(row, home.find(Notes.key("one")))
        }
    }
}
