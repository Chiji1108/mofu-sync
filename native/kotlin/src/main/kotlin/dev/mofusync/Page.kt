package dev.mofusync

import kotlinx.serialization.json.*

enum class Coverage {
    NOT_LOADED,
    PARTIAL,
    COMPLETE,
}

/**
 * Local window and the held server ranges, read together. Complete describes coverage at the last
 * exchange, not the connection state.
 */
data class Page<R>(val rows: List<R>, val hasMoreLocal: Boolean, val ranges: List<HeldRange>) {
    val coverage: Coverage
        get() =
            when {
                ranges.isEmpty() -> Coverage.NOT_LOADED
                ranges.size == 1 && !ranges.first().hasOlder && !ranges.first().hasNewer ->
                    Coverage.COMPLETE
                else -> Coverage.PARTIAL
            }
}

fun <R> MofuReader.page(query: Query<R>, size: Int, partition: Any? = null): Page<R> {
    val key = requireNotNull(scope) { "Use an actor scope for a page" }
    require(size in 1 until Int.MAX_VALUE && query.limit == null) {
        "Choose a positive size and remove limit"
    }
    val table = query.table
    key.validate(table)
    val spec =
        query.database.storage.definitions
            .getValue(key.kind.name)
            .tables
            .getValue(table.nameOfTable)
    val field = spec.optString("partitionBy")
    require(
        (field != null || spec["paged"]?.jsonPrimitive?.booleanOrNull == true) &&
            (field == null) == (partition == null)
    ) {
        "Check the partition key for " + table.nameOfTable
    }
    val value = partition.reference()
    val filtered =
        if (field == null) query
        else query.where(MofuFilter(quote(field) + " COLLATE BINARY IS ?", listOf(partition)))
    val order =
        query.order.ifEmpty { listOf(table.byArrival(newestFirst = true)) } +
            table.keyOfTable.map { Order<R>(quote(it) + " ASC") }
    val rows = all(filtered.orderBy(*order.toTypedArray()).limit(size + 1))
    val args = listOf(key.kind.name + "/" + key.id, table.nameOfTable, value.toString())
    val ranges = metadata(script("range"), args, "mofu_partitions").single().text("message")
    return Page(
        rows.take(size),
        rows.size > size,
        parse(ranges).jsonArray.map {
            HeldRange(it.jsonArray[0].jsonPrimitive.long, it.jsonArray[1].jsonPrimitive.longOrNull)
        },
    )
}

suspend fun <R> Query<R>.page(size: Int, partition: Any? = null) =
    database.fetch(scope) { page(this@page, size, partition) }

fun <R> Query<R>.watchPage(size: Int, partition: Any? = null) =
    database.watch(scope) { page(this@watchPage, size, partition) }
