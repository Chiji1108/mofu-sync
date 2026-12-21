package dev.mofusync.example.workspace

import dev.mofusync.*
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Assume.assumeNotNull
import org.junit.Test

class WorkspaceTest {
    @Test
    fun workspace() = runBlocking {
        val origin = System.getenv("MOFU_WORKSPACE_URL")
        assumeNotNull(origin)
        val group = System.getenv("MOFU_WORKSPACE")!!
        val user = System.getenv("MOFU_ACCOUNT")!!
        WorkspaceSession.open(origin!!, user, null) { System.getenv("MOFU_LOGIN") }
            .use { session ->
                session.refresh(group)
                val db = session.db
                val channel = db.from(Channels).where(Channels.workspace eq group).first()!!.id
                assertEquals("Ship it", db.from(MyTasks).first()!!.title)
                val actor = session.client.actor(Sync.workspace, group)
                actor.partition(Messages, channel).loadNewest()
                val history = session.messages(group, channel)
                assertEquals(listOf("First"), history.watch().first().map { it.body })
                val release = db.from(Tasks).where(Tasks.id eq "release")
                val notes = release.first()!!.notes
                assertEquals("Swift", notes.text)
                release.update(
                    Tasks.notes.set(notes.insert(notes.length, " + Kotlin")),
                    Tasks.votes.add(1L),
                )
                val scope = session.client.workspace(group)
                val swift = scope.from(Files).first()!!.file
                assertEquals("swift.bin", swift.name)
                val bytes = ByteArray(9 * 1024 * 1024) { 83 }
                assertArrayEquals(bytes, scope.download(swift, cache = true))
                assertArrayEquals(bytes, scope.localAttachment(swift))
                assertTrue(scope.evictAttachment(swift))
                assertNull(scope.localAttachment(swift))
                scope.atomic {
                    val attachment =
                        createAttachment(ByteArray(bytes.size) { 75 }, name = "kotlin.bin")
                    insertMessages("second", channel, user, "Second")
                    insertFiles("kotlin", "second", "file", attachment)
                }
                assertEquals(1L, db.from(Tasks).where(Tasks.isPending()).count())
                if (System.getenv("MOFU_FILE_FAULT") != null) {
                    val error = runCatching { actor.sync() }.exceptionOrNull()
                    assertTrue(error is java.io.IOException && error.message!!.contains("503"))
                    assertEquals(bytes.size.toLong(), scope.watchUploads().first().single().sent)
                }
                actor.sync()
                assertTrue(scope.uploads().isEmpty())
                assertEquals(0L, db.from(Tasks).where(Tasks.isPending()).count())
                assertEquals(2L, db.from(Messages).where(Messages.arrivedAfter(0)).count())
            }
    }

    @Test
    fun offline() = runBlocking {
        WorkspaceSession.open("https://workspace.example", "me", null) { null }
            .use { session ->
                session.send("team", "general", "Hello")
                assertEquals("Hello", session.messages("team", "general").first()?.body)
                assertEquals(1L, session.db.from(Messages).where(Messages.isPending()).count())
            }
    }
}
