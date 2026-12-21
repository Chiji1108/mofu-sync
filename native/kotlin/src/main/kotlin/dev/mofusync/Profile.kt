package dev.mofusync

import kotlin.time.Duration
import kotlin.time.TimeSource

/** SQLite's diagnostic tree. Detail text depends on the SQLite version. */
data class MofuPlanStep(val id: Long, val parent: Long, val detail: String)

data class MofuQueryTrace(
    val sql: String,
    val parameterCount: Int,
    val rowCount: Int,
    val duration: Duration,
    val plan: List<MofuPlanStep>,
)

data class MofuQueryProfile<T>(val value: T, val statements: List<MofuQueryTrace>)

internal class ReadTrace {
    val statements = mutableListOf<MofuQueryTrace>()

    fun run(storage: Storage, sql: String, args: List<Any?>): List<MofuRow> {
        val start = TimeSource.Monotonic.markNow()
        val rows = storage.run(sql, args)
        val duration = start.elapsedNow()
        val plan = if (sql.isExplainable()) {
            storage.run("EXPLAIN QUERY PLAN $sql", args).map {
                MofuPlanStep(it.long("id"), it.long("parent"), it.text("detail"))
            }
        } else emptyList()
        statements.add(MofuQueryTrace(sql, args.size, rows.size, duration, plan))
        return rows
    }
}

/** Run this read once in one SQLite snapshot. No bound values enter the log. */
suspend fun <T> MofuDatabase.profile(request: MofuRequest<T>) = profile(null, request)

suspend fun <T> MofuScope.profile(request: MofuRequest<T>) = database.profile(key, request)

private suspend fun <T> MofuDatabase.profile(
    scope: ScopeKey?,
    request: MofuRequest<T>,
): MofuQueryProfile<T> = fetch(scope) {
    val log = ReadTrace()
    trace = log
    MofuQueryProfile(request(), log.statements.toList())
}
