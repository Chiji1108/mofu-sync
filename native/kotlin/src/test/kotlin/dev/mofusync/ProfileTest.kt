package dev.mofusync

import dev.mofusync.notes.*
import kotlin.test.*
import kotlin.time.Duration
import kotlinx.coroutines.runBlocking

class ProfileTest {
    @Test
    fun traceOneReadAndKeepBindingsPrivate() = runBlocking {
        MofuDatabase.open(Sync.schema).use { db ->
            val home = db.notebook("sensitive-id")
            home.insertNotes("one", "Private memo")
            home.insertComments("reply", "one", "Hello")
            db.notebook("work").insertNotes("two", "Private memo")
            val trace = home.profile {
                val results = all(from(Notes).where(Notes.title eq "Private memo"))
                val n = count(from(Notes).where(Notes.search("Private")))
                val stats = Queries.noteStats(0, 5).invoke(this)
                val raw = sql("SELECT length(?)", listOf("hidden"))
                listOf(results.size.toLong(), n, stats.size.toLong(), raw.size.toLong())
            }
            assertEquals(listOf(1L, 1L, 1L, 1L), trace.value)
            assertEquals(listOf(2, 2, 4, 1), trace.statements.map { it.parameterCount })
            assertTrue(trace.statements.all { it.rowCount == 1 && it.duration >= Duration.ZERO && it.plan.isNotEmpty() })
            assertTrue(trace.statements.first().plan.any { "notes_by_title" in it.detail })
            assertFalse("sensitive-id" in trace.statements.toString())
            assertFalse("Private" in trace.statements.toString())
            assertFails { db.profile { sql("DELETE FROM notes") } }
            val after = db.profile { count(from(Notes)) }
            assertEquals(2L, after.value)
            assertEquals(1, after.statements.size)
        }
    }
}
