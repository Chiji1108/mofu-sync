package dev.mofusync

import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.map

/** A generated column or a built-in SQLite aggregate of the same table. */
open class MofuExpression<R, T> internal constructor(
    internal val selected: String,
    internal val codec: Codec<T>,
    internal val column: String? = null,
) {
    fun read(row: MofuRow, index: Int): T = codec.decode(row.values[index])

    fun asc() = Order<R>("$selected ASC")

    fun desc() = Order<R>("$selected DESC")
}

fun <R> countRows() = MofuExpression<R, Long>("COUNT(*)", Codecs.integer)

fun <R, T> MofuColumn<R, T>.count() =
    MofuExpression<R, Long>("COUNT($selected)", Codecs.integer)

fun <R, T> MofuColumn<R, T>.countDistinct() =
    MofuExpression<R, Long>("COUNT(DISTINCT $selected)", Codecs.integer)

fun <R, N : Number?> MofuColumn<R, N>.sum() =
    MofuExpression<R, N?>("SUM($selected)", codec.nullable())

fun <R, N : Number?> MofuColumn<R, N>.avg() =
    MofuExpression<R, Double?>("AVG($selected)", Codecs.real.nullable())

fun <R, T : Comparable<*>?> MofuColumn<R, T>.min() =
    MofuExpression<R, T?>("MIN($selected)", codec.nullable())

fun <R, T : Comparable<*>?> MofuColumn<R, T>.max() =
    MofuExpression<R, T?>("MAX($selected)", codec.nullable())

class MofuProjection<R, T> internal constructor(
    internal val query: Query<R>,
    private val fields: List<MofuExpression<R, *>>,
    private val groups: List<String> = emptyList(),
    internal val decode: (MofuRow) -> T,
) {
    fun groupBy(first: MofuColumn<R, *>, vararg rest: MofuColumn<R, *>) =
        MofuProjection(query, fields, groups + first.name + rest.map { it.name }, decode)

    fun orderBy(vararg order: Order<R>) =
        MofuProjection(query.orderBy(*order), fields, groups, decode)

    fun limit(count: Int, offset: Int = 0) =
        MofuProjection(query.limit(count, offset), fields, groups, decode)

    internal val sql: String
        get() {
            val columns = fields.mapNotNull { it.column }
            if (groups.isNotEmpty() || columns.size != fields.size) {
                for (name in columns) require(name in groups) { "Include $name in groupBy or aggregate it" }
            }
            return "SELECT " +
                fields.joinToString(",") { it.selected } +
                " FROM " + quote(query.table.nameOfTable) + query.suffix(groups)
        }

    internal fun takeFirst() = MofuProjection(query.takeFirst(), fields, groups, decode)

    suspend fun all(): List<T> = query.database.read(sql, query.args).map(decode)

    suspend fun first(): T? = takeFirst().all().firstOrNull()

    // Compare SQLite values before decoding, including the bytes of BLOBs.
    fun watch(): Flow<List<T>> =
        query.database.watch(query.scope) { rows(query, statement = this@MofuProjection.sql) }
            .map { rows -> rows.map(decode) }

    fun watchFirst(): Flow<T?> = takeFirst().watch().map { it.firstOrNull() }
}

fun <R, A> Query<R>.select(a: MofuExpression<R, A>) =
    MofuProjection(this, listOf(a)) { a.read(it, 0) }

fun <R, A, B> Query<R>.select(a: MofuExpression<R, A>, b: MofuExpression<R, B>) =
    MofuProjection(this, listOf(a, b)) { a.read(it, 0) to b.read(it, 1) }

fun <R, A, B, C> Query<R>.select(
    a: MofuExpression<R, A>,
    b: MofuExpression<R, B>,
    c: MofuExpression<R, C>,
) = MofuProjection(this, listOf(a, b, c)) { Triple(a.read(it, 0), b.read(it, 1), c.read(it, 2)) }

fun <R, T> MofuReader.all(projection: MofuProjection<R, T>): List<T> =
    rows(projection.query, statement = projection.sql).map(projection.decode)

fun <R, T> MofuReader.first(projection: MofuProjection<R, T>): T? =
    all(projection.takeFirst()).firstOrNull()
