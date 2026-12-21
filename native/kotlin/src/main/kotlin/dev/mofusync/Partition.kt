package dev.mofusync

import kotlin.time.Duration
import kotlin.time.Duration.Companion.seconds
import kotlinx.serialization.json.*
import mofu.v1.Sync as V1

class MofuKey<R>(internal val values: List<Any?>)

internal fun Any?.reference(): JsonPrimitive =
    when (this) {
        null -> JsonNull
        is String -> JsonPrimitive(this)
        is Long,
        is Int -> JsonPrimitive(this as Number)
        is Double -> JsonPrimitive(also { require(it.isFinite()) })
        else -> error("A key or partition needs text or a finite number")
    }

private fun <R> SyncedActor.checkTable(table: MofuTable<R>): JsonObject {
    require(table.actorOfTable == projection.name)
    val spec = projection.tables.getValue(table.nameOfTable)
    require(
        spec.optString("partitionBy") != null || spec["paged"]?.jsonPrimitive?.booleanOrNull == true
    ) {
        "Expected a paged or partitioned table in this actor"
    }
    return spec
}

fun <R> SyncedActor.partition(table: MofuTable<R>, value: Any? = null): Partition {
    val spec = checkTable(table)
    require((spec.optString("partitionBy") == null) == (value == null)) {
        "Check the partition key"
    }
    return Partition(
        this,
        table.nameOfTable,
        value.reference(),
        spec["paged"]?.jsonPrimitive?.booleanOrNull == true,
    )
}

suspend fun <R> SyncedActor.loadRows(table: MofuTable<R>, keys: List<MofuKey<R>>) {
    checkTable(table)
    val remaining =
        keys
            .map { key ->
                require(key.values.size == table.keyOfTable.count { it != table.actorOfTable })
                V1.Key.newBuilder().addAllValues(key.values.map { it.reference().wire() }).build()
            }
            .toMutableSet()
    while (remaining.isNotEmpty()) {
        val ask =
            V1.Ask.newBuilder()
                .setRequest(1)
                .setTable(table.nameOfTable)
                .setKeys(V1.Ask.Keys.newBuilder().addAllKeys(remaining.take(100)))
                .build()
        val page = checkNotNull(perform(ask))
        val before = remaining.size
        remaining.removeAll(page.goneList.toSet())
        for (row in page.rowsList) {
            if (page.getNames(row.table).table == table.nameOfTable) remaining.remove(row.key)
        }
        check(remaining.size < before) { "The page answered no keys" }
    }
}

class Partition
internal constructor(
    private val actor: SyncedActor,
    private val table: String,
    private val value: JsonPrimitive,
    private val paged: Boolean,
) {
    internal val key
        get() = table to value

    /** Keep the actor up to date and fetch a missing page after reconnecting. */
    suspend fun hold(pollEvery: Duration = 30.seconds, realtime: Boolean = false) =
        actor.follow(pollEvery, realtime, this)

    suspend fun ranges() = actor.db.access { ranges(actor.name, table, value) }

    private suspend fun ask(before: Long? = null, after: Long? = null) {
        val part = V1.Ask.Partition.newBuilder().setPartition(value.wire())
        if (before != null) part.before = before
        if (after != null) part.after = after
        actor.perform(V1.Ask.newBuilder().setRequest(1).setTable(table).setPartition(part).build())
    }

    suspend fun loadNewest() {
        if (ranges().lastOrNull()?.hasNewer != false) ask()
        if (!paged) while (ranges().lastOrNull()?.hasOlder == true) loadOlder()
    }

    suspend fun loadOlder(range: HeldRange? = null) {
        val list = ranges()
        val held = range ?: list.lastOrNull() ?: return loadNewest()
        if (
            held.hasOlder &&
                list.none { it.after < held.after && (it.through ?: Long.MAX_VALUE) >= held.after }
        ) {
            ask(before = held.after)
        }
    }

    suspend fun loadNewer(range: HeldRange) {
        val through = range.through ?: return
        if (ranges().none { it.after <= through && (it.through ?: Long.MAX_VALUE) > through })
            ask(after = through)
    }

    suspend fun loadAround(arrival: Long) {
        require(arrival >= 0)
        loadNewest()
        if (arrival > 0) loadOlder(HeldRange(arrival, null))
        loadNewer(HeldRange(arrival, arrival))
    }
}
