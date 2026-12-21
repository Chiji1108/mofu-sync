package dev.mofusync.notes.app

import android.widget.FrameLayout
import android.widget.TextView
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import dev.mofusync.MofuClient
import dev.mofusync.MofuDatabase
import dev.mofusync.SyncException
import dev.mofusync.SyncStatus
import dev.mofusync.notes.*
import java.util.UUID
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.first
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class WidgetTest {
    @Test
    fun editInWidgetProcessAndSendOnReopen() = runBlocking {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val context = instrumentation.targetContext
        val server = requireNotNull(InstrumentationRegistry.getArguments().getString("server"))
        val space = UUID.randomUUID().toString()
        check(!context.notesFile.exists()) { "Use a fresh test installation" }
        assertNull(NoteWidget.snapshot(context))
        assertFalse(context.notesFile.exists())
        MofuDatabase.open(Sync.schema, context.notesFile, "demo").use { db ->
            db.insert(Notes, NotesRow("welcome", "tap", notebook = space))
            val changed = async {
                withTimeout(10_000) { db.welcome().watch().first { it.single().views == 1L } }
            }
            val current = requireNotNull(NoteWidget.snapshot(context))
            var clicked = false
            instrumentation.runOnMainSync {
                val view = NoteWidget.render(context, current).apply(context, FrameLayout(context))
                clicked = view.performClick()
            }
            assertTrue(clicked)
            assertEquals(1L, changed.await().single().views)
        }
        val row = requireNotNull(NoteWidget.snapshot(context))
        assertEquals(1L, row.views)
        val marker = context.noBackupFilesDir.resolve("notes.sqlite.mofu-replica")
        val moved = context.noBackupFilesDir.resolve("original.marker")
        check(marker.renameTo(moved))
        val unavailable = NoteWidget.snapshot(context, edit = true)
        assertNull(unavailable)
        assertFalse(marker.exists())
        check(moved.renameTo(marker))
        // Mimic a launcher reusing a RemoteViews hierarchy after the file becomes unavailable.
        var shown: String? = null
        var placeholder: String? = null
        instrumentation.runOnMainSync {
            val view =
                NoteWidget.render(context, row).apply(context, FrameLayout(context)) as TextView
            shown = view.text.toString()
            NoteWidget.render(context, unavailable).reapply(context, view)
            placeholder = view.text.toString()
        }
        assertEquals(context.getString(R.string.note_count, "tap", 1L), shown)
        assertEquals(context.getString(R.string.open_notes), placeholder)
        MofuDatabase.open(Sync.schema, context.notesFile, "demo").use { app ->
            val actor = MofuClient(app, server) { "local-test" }.actor(Sync.notebook, space)
            assertEquals(2L, actor.pending().count)
            actor.sync()
            assertTrue(actor.pending().isEmpty)
        }
        MofuDatabase.open(Sync.schema, identity = "demo").use { second ->
            val actor = MofuClient(second, server) { "local-test" }.actor(Sync.notebook, space)
            // The Android driver must surface an incoming constraint as a stopped
            // sync, even when the other device wrote from a widget process.
            second.execute("CREATE UNIQUE INDEX one_title ON notes(title)")
            second.execute("INSERT INTO notes(id,title) VALUES('private','tap')")
            val failure = runCatching { actor.sync() }.exceptionOrNull()
            assertTrue(failure is SyncException)
            assertEquals(SyncStatus.LOCAL_CONFLICT, (failure as SyncException).status)
            assertEquals(SyncStatus.LOCAL_CONFLICT, actor.status.value)
            assertEquals("private", second.from(Notes).all().single().id)
            second.execute("UPDATE notes SET title='personal' WHERE id='private'")
            actor.sync()
            assertEquals(1L, second.welcome().all().single().views)
            assertEquals(2, second.from(Notes).all().size)
        }
    }
}
