import app.generated.Sync
import dev.mofusync.MofuDatabase

// Recreate the imported schema in memory. The original stays in place.
suspend fun main() {
    MofuDatabase.open(Sync.schema).use { db ->
        val tables = db.read(
            """
            SELECT name FROM sqlite_schema WHERE type = 'table'
            AND name NOT GLOB 'sqlite_*' AND name NOT GLOB 'mofu_*' AND name NOT GLOB '_mofu_*'
            ORDER BY name
            """.trimIndent()
        )
        for (table in tables) println(table.text("name"))
    }
}
