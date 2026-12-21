import app.generated.Sync
import app.generated.Todos
import dev.mofusync.*
import java.io.File

suspend fun main() {
    MofuDatabase.open(Sync.schema, File("tasks-kotlin.sqlite")).use { db ->
        val task = db.upsert(Todos.input("a", "Buy tea", System.currentTimeMillis()))
        println(task.done)

        val pending = db.from(Todos).where(Todos.done eq false).orderBy(Todos.createdAt.asc())
        for (row in pending.all()) println(row.title)
    }
}
