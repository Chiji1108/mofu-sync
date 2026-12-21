package dev.mofusync

data class MofuValidationIssue(
    val table: String,
    val field: String,
    val code: String,
    val limit: Double? = null,
)

class MofuValidationException(val issues: List<MofuValidationIssue>) :
    IllegalArgumentException(issues.joinToString("\n") { it.table + "." + it.field + " violates " + it.code })

/** The constants supplied by the generated schema. */
class MofuFieldRule(
    internal val name: String,
    private val required: Boolean,
    private val nullable: Boolean,
    internal val limits: Map<String, Double> = emptyMap(),
) {
    internal fun check(values: Map<String, Any?>, inserting: Boolean): String? {
        if (name !in values) return if (inserting && required) "required" else null
        val n = when (val value = values[name]) {
            null -> return if (nullable) null else "null"
            is Long -> {
                if (value !in -9_007_199_254_740_991L..9_007_199_254_740_991L) return "type"
                value.toDouble()
            }
            is Double -> if (value.isFinite()) value else return "type"
            is String -> {
                if (limits.isEmpty()) return null
                // Reject unpaired UTF-16 surrogates before SQLite encodes the string.
                var at = 0
                var count = 0
                while (at < value.length) {
                    val scalar = value.codePointAt(at)
                    if (scalar == 0 || scalar in 0xd800..0xdfff) return "unicode"
                    at += Character.charCount(scalar)
                    count++
                }
                count.toDouble()
            }
            else -> return null
        }
        return limits.entries.firstOrNull { (code, limit) ->
            when (code) {
                "minLength", "minimum" -> n < limit
                "maxLength", "maximum" -> n > limit
                "exclusiveMinimum" -> n <= limit
                "exclusiveMaximum" -> n >= limit
                else -> error("Unsupported field rule: $code")
            }
        }?.key
    }
}

internal fun MofuTable<*>.validateFields(
    values: Map<String, Any?>,
    inserting: Boolean,
    implicitActor: Boolean = false,
) {
    val issues = fieldRules.mapNotNull { rule ->
        if (implicitActor && rule.name == actorOfTable && rule.name !in values) return@mapNotNull null
        val code = rule.check(values, inserting) ?: return@mapNotNull null
        MofuValidationIssue(nameOfTable, rule.name, code, rule.limits[code])
    }
    if (issues.isNotEmpty()) throw MofuValidationException(issues)
}

/** Check a record, or just the supplied assignments, before opening a database. */
fun <R> MofuTable<R>.validate(row: R) = validateFields(columnsOfTable.zip(write(row)).toMap(), inserting = true)

fun <R> MofuTable<R>.validate(vararg edits: Assignment<R>) =
    validateFields(edits.filterNot { it.increment }.associate { it.name to it.value }, inserting = false)

internal inline fun <T> MofuTable<*>.reportChecks(block: () -> T): T =
    try {
        block()
    } catch (e: Exception) {
        val message = e.message.orEmpty()
        for (rule in fieldRules.sortedByDescending { it.name.length }) {
            if (rule.limits.isEmpty()) continue
            for (code in rule.limits.keys + listOf("type", "unicode")) {
                if (message.contains("mofu:" + code + ":" + nameOfTable + "." + rule.name)) {
                    val issue = MofuValidationIssue(nameOfTable, rule.name, code, rule.limits[code])
                    throw MofuValidationException(listOf(issue)).also { it.initCause(e) }
                }
            }
        }
        throw e
    }
