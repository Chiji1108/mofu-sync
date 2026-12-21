package dev.mofusync

import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.map

internal fun quote(name: String) = "\"" + name.replace("\"", "\"\"") + "\""

abstract class MofuTable<R>(
    val nameOfTable: String,
    val columnsOfTable: List<String>,
    val keyOfTable: List<String>,
    val actorOfTable: String? = null,
    rules: List<MofuFieldRule> = emptyList(),
    internal val rowIdOfTable: String? = null,
) {
    internal val fieldRules = rules
    protected fun <T> column(name: String, codec: Codec<T>) = MofuColumn<R, T>(nameOfTable, name, codec)

    /** Called by a generated table with a local FTS5 index. */
    protected fun fullText(
        term: String, match: String, short: String? = null, columns: Int = 1,
    ): MofuFilter<R> {
        if (term.isEmpty() || '\u0000' in term) return MofuFilter("0", emptyList())
        if (short != null && term.length < 6 && term.codePointCount(0, term.length) < 3)
            return MofuFilter(short, List(columns) { term })
        val phrase = "\"" + term.replace("\"", "\"\"") + if (short == null) "\"*" else "\""
        return MofuFilter(match, listOf(phrase))
    }

    abstract fun read(row: MofuRow): R

    abstract fun write(row: R): List<Any?>

    // Match the capture triggers, including actor-scoped composite keys.
    private fun metadata(): String {
        val actor = actorOfTable ?: return "0"
        fun literal(value: String) = "'" + value.replace("'", "''") + "'"
        fun field(column: String) = quote(nameOfTable) + "." + quote(column)
        val keys = keyOfTable.filterNot { it == actor }.joinToString(",") { field(it) }
        return "actor = " +
            literal("$actor/") +
            " || " +
            field(actor) +
            " AND [table] = " +
            literal(nameOfTable) +
            " AND [key] = json_array($keys)"
    }

    fun isPending() =
        MofuFilter<R>(
            "EXISTS(SELECT 1 FROM mofu_rows WHERE " + metadata() + " AND pending IS NOT NULL)",
            emptyList(),
        )

    /** Server insertion order. Unconfirmed inserts appear at the newest end. */
    fun byArrival(newestFirst: Boolean = false) =
        Order<R>(
            "(SELECT arrival FROM mofu_rows WHERE " +
                metadata() +
                ") " +
                (if (newestFirst) "DESC NULLS FIRST" else "ASC NULLS LAST")
        )

    fun arrivedAfter(version: Long) =
        MofuFilter<R>(
            "(SELECT arrival FROM mofu_rows WHERE " + metadata() + ") > ?",
            listOf(version),
        )

    internal val fields = columnsOfTable.joinToString(",") { quote(it) }
    // Override imported conflict policies on shared tables. REPLACE can
    // otherwise remove a row owned by a different actor.
    internal val insertInto = if (actorOfTable == null) "INSERT INTO " else "INSERT OR ABORT INTO "
    internal val updatePrefix = if (actorOfTable == null) "UPDATE " else "UPDATE OR ABORT "
    internal val insertSql =
        insertInto +
            quote(nameOfTable) +
            " (" +
            fields +
            ") VALUES (" +
            columnsOfTable.joinToString(",") { "?" } +
            ")"
}

class MofuFilter<R>
internal constructor(
    internal val sql: String,
    internal val args: List<Any?>,
    internal val external: Boolean = false,
) {
    infix fun and(other: MofuFilter<R>) =
        MofuFilter<R>("($sql AND ${other.sql})", args + other.args, external || other.external)

    infix fun or(other: MofuFilter<R>) =
        MofuFilter<R>("($sql OR ${other.sql})", args + other.args, external || other.external)

    operator fun not() = MofuFilter<R>("NOT ($sql)", args, external)
}

class Order<R> internal constructor(internal val sql: String)

class Assignment<R>
internal constructor(internal val name: String, internal val increment: Boolean, internal val value: Any?) {
    private val expression = if (increment) quote(name) + " + ?" else "?"
    internal val sql = quote(name) + " = " + expression
    internal val changed = quote(name) + " COLLATE BINARY IS NOT ($expression)"
}

class MofuColumn<R, T> internal constructor(
    private val tableName: String,
    val name: String,
    codec: Codec<T>,
) : MofuExpression<R, T>(quote(name), codec, name) {
    /** Use in a typed extension. Only bound arguments contain values. */
    fun predicate(sql: String, args: List<Any?>) = MofuFilter<R>(sql, args, external = true)

    fun bind(value: T): Any? {
        if (value is Double && !value.isFinite()) {
            throw MofuValidationException(listOf(MofuValidationIssue(tableName, name, "type")))
        }
        return codec.encode(value)
    }

    private fun test(op: String, value: T) =
        MofuFilter<R>(quote(name) + " $op ?", listOf(bind(value)))

    infix fun eq(value: T) = test("IS", value)

    infix fun ne(value: T) = test("IS NOT", value)

    infix fun gt(value: T) = test(">", value)

    infix fun gte(value: T) = test(">=", value)

    infix fun lt(value: T) = test("<", value)

    infix fun lte(value: T) = test("<=", value)

    fun set(value: T) = Assignment<R>(name, false, bind(value))
}

fun <R> MofuColumn<R, String>.like(value: String) =
    MofuFilter<R>(quote(name) + " LIKE ?", listOf(value))

fun <R, N : Number> MofuColumn<R, N>.add(amount: N) =
    Assignment<R>(name, true, bind(amount))

class Query<R>
internal constructor(
    internal val database: MofuDatabase,
    internal val table: MofuTable<R>,
    private val filter: MofuFilter<R>? = null,
    internal val order: List<Order<R>> = emptyList(),
    internal val limit: Int? = null,
    private val offset: Int = 0,
    internal val scope: ScopeKey? = null,
) {
    init {
        scope?.validate(table)
    }

    internal val external = filter?.external == true

    fun where(condition: MofuFilter<R>) =
        Query(database, table, filter?.and(condition) ?: condition, order, limit, offset, scope)

    fun orderBy(vararg columns: Order<R>) =
        Query(database, table, filter, columns.toList(), limit, offset, scope)

    fun limit(count: Int, offset: Int = 0): Query<R> {
        require(count >= 0 && offset >= 0)
        return Query(database, table, filter, order, count, offset, scope)
    }

    private val clause =
        when {
            scope != null ->
                " WHERE " +
                    quote(scope.kind.name) +
                    " COLLATE BINARY IS ?" +
                    (filter?.let { " AND (" + it.sql + ")" } ?: "")
            filter != null -> " WHERE " + filter.sql
            else -> ""
        }
    internal val args = listOfNotNull(scope?.id) + filter?.args.orEmpty()
    internal val suffix = suffix(emptyList())
    internal fun suffix(groups: List<String>) = buildString {
        append(clause)
        if (groups.isNotEmpty()) append(" GROUP BY ").append(groups.joinToString(",") { quote(it) })
        if (order.isNotEmpty()) append(" ORDER BY ").append(order.joinToString(",") { it.sql })
        if (limit != null) append(" LIMIT $limit OFFSET $offset")
    }
    internal val sql = "SELECT " + table.fields + " FROM " + quote(table.nameOfTable) + suffix

    internal fun takeFirst() = limit(minOf(1, limit ?: 1), offset)

    fun <Target, ID> include(reference: MofuReference<R, Target, ID>) = JoinedQuery(this, reference)

    fun <C> includeMany(path: ChildSet<R, C>) = FamilyQuery(this, path.many)

    internal fun target(): String {
        require(filter != null && limit == null && order.isEmpty()) {
            "Change rows with a filter without limit or orderBy. Use SQL explicitly for a whole table."
        }
        return clause
    }

    suspend fun all(): List<R> = database.read(sql, args).map(table::read)

    suspend fun first(): R? = takeFirst().all().firstOrNull()

    suspend fun count(): Long =
        database.read("SELECT count(*) AS n FROM ($sql)", args).single().long("n")

    fun watch(): Flow<List<R>> =
        database.watch(scope) { rows(this@Query) }.map { rows -> rows.map(table::read) }

    fun watchFirst(): Flow<R?> = takeFirst().watch().map { it.firstOrNull() }

    fun watchCount(): Flow<Long> = database.watch(scope) { count(this@Query) }

    suspend fun update(vararg edits: Assignment<R>) = database.write { update(this@Query, *edits) }

    suspend fun updateReturning(vararg edits: Assignment<R>) =
        database.write { updateReturning(this@Query, *edits) }

    suspend fun deleteReturning() = database.write { deleteReturning(this@Query) }

    suspend fun delete() = database.write { delete(this@Query) }
}

/** The body is synchronous. Network suspension never holds a SQLite write lock. */
class MofuTransaction
internal constructor(private val db: MofuDatabase, private val storage: Storage) {
    private val owner = Thread.currentThread()
    internal var active = true
    internal var scope: ScopeKey? = null

    fun actorID(kind: MofuActor): String =
        requireNotNull(scope?.takeIf { it.kind == kind }) { "Use the matching actor scope" }.id

    fun <R> from(table: MofuTable<R>) = Query(db, table, scope = scope)

    fun <R> find(key: MofuKey<R>): R? =
        all(from(key.table).where(key.filter(scope)).takeFirst()).firstOrNull()

    private fun validate(query: Query<*>) {
        require(db === query.database && (scope == null || query.scope == scope)) {
            "Different database or scope"
        }
    }

    fun sql(statement: String, args: List<Any?> = emptyList()): List<MofuRow> {
        check(active && Thread.currentThread() === owner) {
            "Transaction has ended or changed threads"
        }
        return storage.runInTransaction(statement, args)
    }

    fun execute(statement: String, args: List<Any?> = emptyList()) {
        sql(statement, args)
    }

    fun <R> insert(table: MofuTable<R>, row: R) {
        val values = table.write(row).toMutableList()
        scope?.let {
            it.validate(table)
            val i = table.columnsOfTable.indexOf(it.kind.name)
            require(i in values.indices && (values[i] == null || values[i] == it.id)) {
                "Cannot insert into a different actor"
            }
            values[i] = it.id
        }
        table.validateFields(table.columnsOfTable.zip(values).toMap(), inserting = true)
        execute(table.insertSql, values)
    }

    fun <R> all(query: Query<R>): List<R> {
        validate(query)
        return sql(query.sql, query.args).map(query.table::read)
    }

    fun <R, T> all(projection: MofuProjection<R, T>): List<T> {
        validate(projection.query)
        return sql(projection.sql, projection.query.args).map(projection.decode)
    }

    fun <R> insert(input: MofuInput<R>): R = save(input, upsert = false)

    fun <R> upsert(input: MofuInput<R>): R = save(input, upsert = true)

    fun <R> insertMany(inputs: List<MofuInput<R>>): List<R> = inputs.map { insert(it) }

    fun <R> upsertMany(inputs: List<MofuInput<R>>): List<R> = inputs.map { upsert(it) }

    fun <R> delete(query: Query<R>) {
        modify(query, null, false)
    }

    fun <R> update(query: Query<R>, vararg edits: Assignment<R>) {
        modify(query, edits, false)
    }

    fun <R> deleteReturning(query: Query<R>) = modify(query, null, true)

    fun <R> updateReturning(query: Query<R>, vararg edits: Assignment<R>) = modify(query, edits, true)

    private fun <R> modify(
        query: Query<R>,
        edits: Array<out Assignment<R>>?,
        returning: Boolean,
    ): List<R> {
        validate(query)
        val table = quote(query.table.nameOfTable)
        val suffix = if (returning) " RETURNING " + query.table.fields else ""
        if (edits == null) {
            return sql("DELETE FROM " + table + query.target() + suffix, query.args).map(query.table::read)
        }
        require(edits.isNotEmpty() && edits.map { it.name }.distinct().size == edits.size) {
            "Set at least one column and each only once"
        }
        query.scope?.let { key ->
            require(edits.none { it.name == key.kind.name }) { "Cannot change actor in an actor scope" }
        }
        query.table.validate(*edits)
        val values = edits.map { it.value }
        val filter = query.target().removePrefix(" WHERE ")
        val changed = edits.joinToString(" OR ") { it.changed }
        val update = query.table.updatePrefix + "$table SET " + edits.joinToString(",") { it.sql }
        val statement = "$update WHERE ($filter) AND ($changed)$suffix"
        return query.table.reportChecks { sql(statement, values + query.args + values).map(query.table::read) }
    }
}
