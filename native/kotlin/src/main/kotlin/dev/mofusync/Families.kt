package dev.mofusync

import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.map

/** One parent and all matching children stored on this replica. */
data class Family<P, C>(val row: P, val children: List<C>)

sealed interface ChildSet<P, C> {
    val many: Many<P, C>
}

internal data class Edge(
    val from: String,
    val table: MofuTable<*>,
    val left: Int,
    val right: Int,
)

class Many<P, C>
internal constructor(
    internal val edges: List<Edge>,
    internal val read: (List<MofuRow>, Int) -> List<C>,
) : ChildSet<P, C> {
    override val many get() = this

    internal fun group(rows: List<MofuRow>, table: MofuTable<P>, offset: Int, key: Int) =
        buildList {
            // At a nested level the referenced id is unique within this actor.
            // Every matching child is contiguous in primary key order.
            val next = offset + table.columnsOfTable.size
            var start = 0
            while (start < rows.size) {
                val fields = rows[start].values
                var end = start + 1
                while (end < rows.size && rows[end].values[key] == fields[key]) end++
                val parent = table.read(MofuRow(table.columnsOfTable, fields.subList(offset, next)))
                add(Family(parent, read(rows.subList(start, end), next)))
                start = end
            }
        }
}

internal fun <R, T, I, C> MofuReference<R, T, I>.children(
    extra: List<Edge>,
    read: (List<MofuRow>, Int) -> List<C>,
): Many<T, C> {
    val step = Edge(target.nameOfTable, source, key, column)
    return Many(listOf(step) + extra) { rows, offset ->
        if (rows.first().values[offset + column] == null) emptyList() else read(rows, offset)
    }
}

/** Follow another reference on the child, preserving the junction row. */
fun <R, T, I, U, K> MofuReference<R, T, I>.including(
    link: MofuReference<R, U, K>,
): Many<T, Joined<R, U, K>> {
    val step = Edge(link.source.nameOfTable, link.target, link.column, link.key)
    return children(listOf(step)) { rows, offset ->
        val columns = source.columnsOfTable + link.target.columnsOfTable
        rows.map { link.read(source, MofuRow(columns, it.values.drop(offset))) }
    }
}

fun <R, T, I, C> MofuReference<R, T, I>.includingMany(next: ChildSet<R, C>): Many<T, Family<R, C>> {
    val path = next.many
    return children(path.edges) { rows, offset ->
        path.group(rows, source, offset, offset + path.edges.first().left)
    }
}

class FamilyQuery<P, C>
internal constructor(private val base: Query<P>, private val path: Many<P, C>) {
    // Apply order and pagination to roots before joining. The outer ordering
    // keeps even very large families contiguous and independent of key types.
    private val sql: String by lazy {
        val root = base.table
        var rank = "_mofu_rank"
        while (root.columnsOfTable.any { it.equals(rank, ignoreCase = true) }) rank += "_"
        val keys = root.keyOfTable.map { Order<P>(quote(it) + " COLLATE BINARY") }
        val order = base.order + keys
        val sort = order.joinToString(",") { it.sql }
        val page = base.orderBy(*if (base.limit == null) emptyArray() else order.toTypedArray())
        val parents = "SELECT row_number() OVER (ORDER BY $sort) AS $rank," +
            root.fields + " FROM " + quote(root.nameOfTable) + page.suffix
        val fields = mutableListOf("p0.*")
        val terms = mutableListOf("p0.$rank")
        val joins = StringBuilder()
        var previous: MofuTable<*> = root
        for ((n, edge) in path.edges.withIndex()) {
            val table = edge.table
            val actor = table.actorOfTable
            require(previous.nameOfTable == edge.from && actor == root.actorOfTable) {
                "Incompatible relation to " + table.nameOfTable
            }
            val a = "p$n."
            val b = "p${n + 1}."
            joins.append(" LEFT JOIN " + quote(table.nameOfTable) + " AS p${n + 1} ON ")
            joins.append(b + quote(table.columnsOfTable[edge.right]) + " COLLATE BINARY = ")
            joins.append(a + quote(previous.columnsOfTable[edge.left]))
            if (actor != null)
                joins.append(" AND " + b + quote(actor) + " COLLATE BINARY IS " + a + quote(actor))
            fields += table.columnsOfTable.map { b + quote(it) }
            terms += table.keyOfTable.map { b + quote(it) + " COLLATE BINARY" }
            previous = table
        }
        "SELECT " + fields.joinToString(",") + " FROM ($parents) AS p0" + joins +
            " ORDER BY " + terms.joinToString(",")
    }

    private fun rows(reader: MofuReader): List<MofuRow> {
        reader.dependencies?.addAll(path.edges.map { it.table.nameOfTable })
        return reader.rows(base, statement = sql)
    }

    private fun decode(rows: List<MofuRow>) = path.group(rows, base.table, 1, 0)

    internal fun fetch(reader: MofuReader) = decode(rows(reader))

    internal fun one() = FamilyQuery(base.takeFirst(), path)

    suspend fun all(): List<Family<P, C>> = decode(base.database.read(sql, base.args))

    suspend fun first(): Family<P, C>? = one().all().firstOrNull()

    fun watch(): Flow<List<Family<P, C>>> =
        base.database.watch(base.scope) { this@FamilyQuery.rows(this) }.map(::decode)

    fun watchFirst(): Flow<Family<P, C>?> = one().watch().map { it.firstOrNull() }
}
