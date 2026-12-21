package dev.mofusync

/** Input factories include the required columns. Omission and a bound SQL null are distinct. */
class MofuInput<R>
private constructor(
    internal val table: MofuTable<R>,
    private val values: Map<String, Any?>,
) {
    constructor(table: MofuTable<R>) : this(table, emptyMap())

    fun <V> set(column: MofuColumn<R, V>, value: V): MofuInput<R> {
        require(column.name in table.columnsOfTable) { "Unknown input column" }
        return MofuInput(table, values + (column.name to column.bind(value)))
    }

    /** Before saving a form. An actor scope supplies the actor at write time. */
    fun validate() = table.validateFields(values, inserting = true, implicitActor = true)

    internal fun encoded(scope: ScopeKey?): Map<String, Any?> {
        if (scope == null) return values
        scope.validate(table)
        val name = scope.kind.name
        require(values[name] == null || values[name] == scope.id) {
            "Cannot insert into a different actor"
        }
        return values + (name to scope.id)
    }
}

/** A database and an actor scope have the same write interface. */
interface MofuWriter {
    suspend fun <T> write(body: MofuTransaction.() -> T): T

    suspend fun <R> insert(input: MofuInput<R>): R = write { insert(input) }

    suspend fun <R> upsert(input: MofuInput<R>): R = write { upsert(input) }

    suspend fun <R> insertMany(inputs: List<MofuInput<R>>): List<R> = write { insertMany(inputs) }

    suspend fun <R> upsertMany(inputs: List<MofuInput<R>>): List<R> = write { upsertMany(inputs) }
}

class MofuKey<R>(internal val table: MofuTable<R>, internal val values: List<Any?>) {
    private val columns = table.keyOfTable.filter { it != table.actorOfTable }

    init {
        require(values.isNotEmpty() && values.size == columns.size && null !in values) {
            "Expected the complete primary key of " + table.nameOfTable
        }
    }

    internal fun filter(scope: ScopeKey?): MofuFilter<R> {
        require(scope != null || columns.size == table.keyOfTable.size) {
            "Use the matching actor scope for a composite key"
        }
        val equal = if (table.actorOfTable == null) " IS ?" else " COLLATE BINARY IS ?"
        return MofuFilter(columns.joinToString(" AND ") { quote(it) + equal }, values)
    }
}

fun <R> MofuReader.find(key: MofuKey<R>): R? = first(from(key.table).where(key.filter(scope)))

fun <R> MofuTransaction.find(key: MofuKey<R>): R? =
    all(from(key.table).where(key.filter(scope)).takeFirst()).firstOrNull()

suspend fun <R> MofuScope.find(key: MofuKey<R>): R? = fetch { find(key) }

suspend fun <R> MofuDatabase.find(key: MofuKey<R>): R? = fetch { find(key) }

fun <R> MofuScope.watch(key: MofuKey<R>) = watch { find(key) }

fun <R> MofuDatabase.watch(key: MofuKey<R>) = watch { find(key) }

internal fun <R> MofuTransaction.save(input: MofuInput<R>, upsert: Boolean): R {
    val table = input.table
    val actor = table.actorOfTable
    val key = table.keyOfTable
    val target = quote(table.nameOfTable)
    val values = input.encoded(scope)
    table.validateFields(values, inserting = true)
    val merge = upsert && (table.rowIdOfTable == null || table.rowIdOfTable in values)
    val names = table.columnsOfTable.filter { it in values }
    val statement = buildString {
        append(table.insertInto).append(target)
        if (names.isEmpty()) append(" DEFAULT VALUES")
        else {
            append(" (").append(names.joinToString(",", transform = ::quote))
            append(") VALUES (").append(names.joinToString(",") { "?" }).append(")")
        }
        if (merge) {
            require(key.isNotEmpty() && key.all { values[it] != null }) {
                "Upsert requires the complete primary key of " + table.nameOfTable
            }
            append(" ON CONFLICT (").append(key.joinToString(",", transform = ::quote)).append(") DO ")
            val edits = names.filter { it != actor && it !in key }.map(::quote)
            if (edits.isEmpty()) append("NOTHING")
            else {
                append("UPDATE SET ").append(edits.joinToString(",") { "$it=excluded.$it" })
                append(" WHERE ")
                if (actor != null) {
                    (key + actor).distinct().map(::quote).forEach { append("$it COLLATE BINARY IS excluded.$it AND ") }
                }
                append(edits.joinToString(" OR ", "(", ")") { "$it COLLATE BINARY IS NOT excluded.$it" })
            }
        }
        append(" RETURNING ").append(table.fields)
    }
    sql(statement, names.map(values::get)).firstOrNull()?.let { return table.read(it) }
    check(merge) { "Insert returned no row" }
    // No UPDATE for unchanged values. Check ownership before returning the existing row.
    val match = if (actor != null && actor !in key) key + actor else key
    val predicate = match.joinToString(" AND ") {
        quote(it) + (if (actor != null) " COLLATE BINARY" else "") + " IS ?"
    }
    val query = "SELECT " + table.fields + " FROM $target WHERE $predicate"
    val current = sql(query, match.map(values::get)).firstOrNull()
    return table.read(requireNotNull(current) { "The primary key belongs to a different actor or differs under BINARY comparison" })
}
