package dev.mofusync

import dev.mofusync.notes.*
import kotlin.io.path.createTempDirectory
import kotlin.test.*
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*

class SearchTest {
    @Test
    fun observesReopenedIndexAndWidgetWrites() = runBlocking {
        val dir = createTempDirectory("mofu-search").toFile()
        try {
            withTimeout(10_000) {
                val file = dir.resolve("data.db")
                MofuDatabase.open(Sync.schema, file).use { writer ->
                    val home = writer.notebook("home")
                    home.insertNotes("one", "東京駅前", draft = "🦊A")
                    writer.notebook("work").insertNotes("other", "東京駅")
                    MofuDatabase.open(Sync.schema, file).use { reader ->
                        val mine = reader.notebook("home")
                        val stream = mine.from(Notes).where(Notes.search("東京駅")).watch().produceIn(this)
                        try {
                            assertEquals("one", stream.receive().single().id)
                            for (term in listOf("東", "東京", "🦊a"))
                                assertEquals(1L, mine.from(Notes).where(Notes.search(term)).count())
                            for (term in listOf("", "東京駅\" OR \"", "\u0000"))
                                assertEquals(0L, mine.from(Notes).where(Notes.search(term)).count())
                            home.from(Notes).where(Notes.id eq "one").update(Notes.title.set("Tea"))
                            assertTrue(stream.receive().isEmpty())
                            writer.execute("UPDATE notes SET draft='東京駅' WHERE id='one'")
                            assertEquals("Tea", stream.receive().single().title)
                            home.from(Notes).where(Notes.id eq "one").delete()
                            assertTrue(stream.receive().isEmpty())
                        } finally {
                            stream.cancel()
                        }
                    }
                }
            }
        } finally {
            dir.deleteRecursively()
        }
    }
}
