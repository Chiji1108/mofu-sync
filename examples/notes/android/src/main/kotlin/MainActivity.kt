package dev.mofusync.notes.app

import android.app.Activity
import android.content.Context
import android.os.Bundle
import android.view.Gravity
import android.widget.Button
import dev.mofusync.MofuDatabase
import dev.mofusync.ReplicaChanged
import dev.mofusync.add
import dev.mofusync.notes.*
import kotlinx.coroutines.*

val Context.notesFile
    get() = noBackupFilesDir.resolve("notes.sqlite")

fun MofuDatabase.welcome() = from(Notes).where(Notes.id eq "welcome")

class MainActivity : Activity() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        val note = Button(this).apply { gravity = Gravity.CENTER }
        setContentView(note)
        val failure = CoroutineExceptionHandler { _, cause ->
            note.isEnabled = false
            note.setText(if (cause is ReplicaChanged) R.string.restore else R.string.unavailable)
            NoteWidget.show(this, null)
        }
        scope.launch(failure) {
            MofuDatabase.open(Sync.schema, notesFile, "demo").use { db ->
                if (db.welcome().first() == null) {
                    db.insert(
                        Notes,
                        NotesRow("welcome", getString(R.string.count_title), notebook = "home"),
                    )
                }
                note.setOnClickListener {
                    launch { db.welcome().update(Notes.views.add(1)) }
                }
                db.welcome().watch().collect { rows ->
                    val row = rows.firstOrNull()
                    note.text = row?.let { getString(R.string.note_count, it.title, it.views) }
                    NoteWidget.show(this@MainActivity, row)
                }
            }
        }
    }

    override fun onDestroy() {
        scope.cancel()
        super.onDestroy()
    }
}
