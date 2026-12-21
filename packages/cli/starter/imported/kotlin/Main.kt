import app.generated.Sync
import dev.mofusync.MofuDatabase
import java.io.File

// pnpm preview supplies a temporary SQLite backup. pnpm kotlin uses memory.
suspend fun main() {
    val snapshot = System.getenv("MOFU_PREVIEW_SNAPSHOT")?.let(::File)
    MofuDatabase.open(Sync.schema, snapshot).use { db ->
        val tables = db.read(
            """
            SELECT name FROM sqlite_schema WHERE type = 'table'
            AND name NOT GLOB 'sqlite_*' AND name NOT GLOB 'mofu_*' AND name NOT GLOB '_mofu_*'
            ORDER BY name
            """.trimIndent()
        )
        for (table in tables) println(table.text("name"))

        // sample
    }
}
