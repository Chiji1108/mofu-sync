package dev.mofusync

// The AndroidX driver prepares one statement but does not expose SQLite's
// authorizer. Keep application SQL from changing the connection or the
// transaction managed by this SDK. This is not a sandbox for untrusted SQL.
private val trivia = Regex("""(?:[\s\uFEFF]|--[^\n]*(?:\n|$)|/\*[\s\S]*?\*/)""")
private val controls =
    Regex(
        """^(BEGIN|COMMIT|END|ROLLBACK|SAVEPOINT|RELEASE|ATTACH|DETACH)\b""",
        RegexOption.IGNORE_CASE,
    )
private val select = Regex("""^(SELECT|WITH|VALUES|EXPLAIN|PRAGMA)\b""", RegexOption.IGNORE_CASE)
private val inspection =
    Regex(
        """PRAGMA\s+(main\.)?([a-z_]+|(table_info|table_xinfo|index_list|index_info|index_xinfo|foreign_key_list)\s*\([^)]*\))\s*;?\s*""",
        RegexOption.IGNORE_CASE,
    )
private val token =
    Regex(
        """'(?:''|[^'])*+'|"(?:""|[^"])*+"|`(?:``|[^`])*+`|\[[^\]]*\]|--[^\n]*|/\*[\s\S]*?\*/|;"""
    )

private fun String.skipTrivia(at: Int = 0): Int {
    var position = at
    while (position < length) {
        val item = trivia.matchAt(this, position) ?: break
        position = item.range.last + 1
    }
    return position
}

internal fun String.isExplainable(): Boolean {
    val start = substring(skipTrivia())
    return !start.startsWith("EXPLAIN", ignoreCase = true) && !start.startsWith("PRAGMA", ignoreCase = true)
}

internal fun String.checkStatement(read: Boolean = false) {
    val start = substring(skipTrivia())
    require(start.isNotEmpty() && '\u0000' !in this && !controls.containsMatchIn(start)) {
        "Mofu manages SQLite transaction boundaries"
    }
    if (read)
        require(select.containsMatchIn(start)) { "Read requests accept SELECT or WITH statements" }
    if (start.startsWith("PRAGMA", ignoreCase = true)) {
        require(inspection.matches(start)) { "Mofu manages SQLite connection settings" }
    }
    if (';' in this) {
        val end = token.findAll(this).firstOrNull { it.value == ";" }?.range?.first ?: return
        require(end > 0 && skipTrivia(end + 1) == length) { "Expected one SQLite statement" }
    }
}

/** Called by generated queries. The compiler inspects the base tables
 * with SQLite before emitting the dependency set and actor CTEs. */
fun MofuReader.querySQL(
    text: String,
    args: List<Any?>,
    actor: String?,
    bindings: Int,
    tables: List<String>,
): List<MofuRow> {
    require(scope?.kind?.name == actor) { "Wrong actor scope for SQL request" }
    text.checkStatement(read = true)
    val owners = List(bindings) { requireNotNull(actorID) }
    return metadata(text, owners + args, *tables.toTypedArray())
}

fun MofuTransaction.databaseSQL(text: String, args: List<Any?>): List<MofuRow> {
    require(scope == null) { "Run a whole-file statement outside the actor scope" }
    return sql(text, args)
}

/** The generated SQL places its owner binding immediately before the original predicate. */
fun MofuTransaction.actorSQL(
    text: String,
    args: List<Any?>,
    actor: String,
    index: Int,
): List<MofuRow> {
    val owner = requireNotNull(scope) { "Run this statement inside the actor scope" }
    require(owner.kind.name == actor) { "Expected a $actor scope for this mutation" }
    return sql(text, args.toMutableList().apply { add(index, owner.id) })
}
