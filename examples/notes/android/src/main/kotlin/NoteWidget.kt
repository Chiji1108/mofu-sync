package dev.mofusync.notes.app

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.util.Log
import android.widget.RemoteViews
import dev.mofusync.MofuDatabase
import dev.mofusync.add
import dev.mofusync.notes.*
import kotlinx.coroutines.*

/**
 * Runs in the :widget process. Its only dependency on the app is the file. A tap works offline,
 * even after the host process has been killed.
 */
class NoteWidget : AppWidgetProvider() {
    companion object {
        private const val INCREMENT = "dev.mofusync.notes.increment"

        private fun tap(context: Context) =
            PendingIntent.getBroadcast(
                context,
                0,
                Intent(context, NoteWidget::class.java).setAction(INCREMENT),
                PendingIntent.FLAG_IMMUTABLE,
            )

        internal fun render(context: Context, row: NotesRow?): RemoteViews {
            val views = RemoteViews(context.packageName, R.layout.note)
            if (row != null) {
                views.setTextViewText(
                    R.id.note,
                    context.getString(R.string.note_count, row.title, row.views),
                )
                views.setOnClickPendingIntent(R.id.note, tap(context))
            } else {
                // A launcher can reuse the existing view. Clear both the old text and its action.
                views.setTextViewText(R.id.note, context.getString(R.string.open_notes))
                views.setOnClickPendingIntent(
                    R.id.note,
                    PendingIntent.getActivity(
                        context,
                        0,
                        Intent(context, MainActivity::class.java),
                        PendingIntent.FLAG_IMMUTABLE,
                    ),
                )
            }
            return views
        }

        fun show(context: Context, row: NotesRow?) {
            AppWidgetManager.getInstance(context)
                .updateAppWidget(
                    ComponentName(context, NoteWidget::class.java),
                    render(context, row),
                )
        }

        internal suspend fun snapshot(context: Context, edit: Boolean = false): NotesRow? {
            if (!context.notesFile.isFile) return null
            return try {
                MofuDatabase.shared(Sync.schema, context.notesFile, "demo", readOnly = !edit).use {
                    db ->
                    if (edit) db.welcome().update(Notes.views.add(1))
                    db.welcome().first()
                }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (failure: Exception) {
                // An unavailable or mismatched database belongs to the main app to recover.
                Log.w("NoteWidget", "Cannot open notes (${failure.javaClass.simpleName})")
                null
            }
        }
    }

    override fun onReceive(context: Context, intent: Intent) {
        val edit = intent.action == INCREMENT
        if (!edit && intent.action != AppWidgetManager.ACTION_APPWIDGET_UPDATE) {
            return super.onReceive(context, intent)
        }
        val pending = goAsync()
        CoroutineScope(Dispatchers.IO).launch {
            try {
                show(context, snapshot(context, edit))
            } finally {
                pending.finish()
            }
        }
    }
}
