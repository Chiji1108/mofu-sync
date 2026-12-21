package dev.mofusync.app

import dev.mofusync.MofuDatabase
import dev.mofusync.MofuStore
import dev.mofusync.notes.Notes
import dev.mofusync.notes.Queries
import dev.mofusync.notes.Sync
import dev.mofusync.notes.notebook
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking

// Use the same explicit imports as application code outside the SDK package.
class StoreApiTest {
    @Test
    fun useGeneratedQueriesAndKeysWithoutImportingOperations() = runBlocking {
        MofuDatabase.open(Sync.schema).use { db ->
            db.write(Queries.savePreference(1, "dark"))
            val settings = Queries.settings()
            assertEquals("dark", db.fetch(settings).single().value)
            assertEquals(db.fetch(settings), db.watch(settings).first())
            assertEquals(db.fetch(settings), db.profile(settings).value)

            val home: MofuStore = db.notebook("home")
            val key = Notes.key("a")
            val saved = home.upsert(Notes.input("a", "Tea"))
            assertEquals(saved, home.find(key))
            assertEquals(saved, home.watch(key).first())
            assertEquals(saved, home.fetch { find(key) })
            assertEquals(saved, db.write { find(key) })
            assertEquals(saved, db.find(key))
            assertEquals(saved, db.watch(key).first())
            assertEquals("home", home.from(Notes).all().single().notebook)
            assertNull(db.notebook("other").find(key))
            assertNull(db.notebook("other").watch(key).first())
        }
    }
}
