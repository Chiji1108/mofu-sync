package dev.mofusync

import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.map

/** The reference is still valid when the target is on an unloaded page. */
sealed interface Related<out Target, out ID> {
    data object None : Related<Nothing, Nothing>

    data class Unavailable<ID>(val id: ID) : Related<Nothing, ID>

    data class Loaded<Target>(val value: Target) : Related<Target, Nothing>
}

data class Joined<R, Target, ID>(val row: R, val related: Related<Target, ID>)

/** Created by the schema generator. */
class MofuReference<R, Target, ID>(
    internal val sql: String,
    internal val column: Int,
    internal val key: Int,
    internal val source: MofuTable<R>,
    internal val target: MofuTable<Target>,
    internal val codec: Codec<ID>,
) : ChildSet<Target, R> {
    override val many: Many<Target, R>
        get() = children(emptyList()) { rows, offset ->
            val columns = source.columnsOfTable
            rows.map { source.read(MofuRow(columns, it.values.subList(offset, offset + columns.size))) }
        }

    internal fun read(source: MofuTable<R>, input: MofuRow): Joined<R, Target, ID> {
        val row = source.read(input)
        val width = source.columnsOfTable.size
        val id = input.values[column] ?: return Joined(row, Related.None)
        if (input.values[width + key] == null)
            return Joined(row, Related.Unavailable(codec.decode(id)))
        val value = target.read(MofuRow(target.columnsOfTable, input.values.drop(width)))
        return Joined(row, Related.Loaded(value))
    }
}

class JoinedQuery<R, Target, ID>
internal constructor(
    private val base: Query<R>,
    private val ref: MofuReference<R, Target, ID>,
) {
    private fun read(input: MofuRow) = ref.read(base.table, input)

    private val sql = ref.sql + base.suffix

    internal fun fetch(reader: MofuReader) = reader.rows(base, ref.target, sql).map(::read)

    suspend fun all(): List<Joined<R, Target, ID>> = base.database.read(sql, base.args).map(::read)

    suspend fun first(): Joined<R, Target, ID>? = base.takeFirst().include(ref).all().firstOrNull()

    fun watch(): Flow<List<Joined<R, Target, ID>>> =
        base.database.watch(base.scope) { rows(base, ref.target, sql) }.map { it.map(::read) }

    fun watchFirst(): Flow<Joined<R, Target, ID>?> =
        base.takeFirst().include(ref).watch().map { it.firstOrNull() }
}

/** Request distinct missing targets. The actor may have no row for a key. */
suspend fun <R, T, ID> MofuScope.loadMissing(
    link: MofuReference<R, T, ID>,
    rows: List<Joined<R, T, ID>>,
): Int {
    key.validate(link.source)
    key.validate(link.target)
    val index = link.source.columnsOfTable.indexOf(kind.name)
    require(index >= 0) { "Missing actor column" }
    val ids = linkedSetOf<ID>()
    for ((row, related) in rows) {
        if (related !is Related.Unavailable) continue
        require(link.source.write(row)[index] == id) { "The reference belongs to another actor" }
        ids += related.id
    }
    if (ids.isNotEmpty()) loadRows(link.target, ids.map { MofuKey(link.target, listOf(link.codec.encode(it))) })
    return ids.size
}
