package dev.mofusync

import com.google.protobuf.ByteString
import kotlinx.serialization.json.*
import mofu.v1.Sync as V1

internal const val EXCHANGE = "application/vnd.mofu.sync"
internal const val MAX_FRAME = 32 * 1024 * 1024

internal fun String.asBytes(): ByteString = ByteString.copyFrom(hexToByteArray())

internal fun ByteString.hex(): String = toByteArray().toHexString()

internal fun hello(known: JsonObject, projection: Projection): V1.FromDevice {
    val h =
        V1.Hello.newBuilder()
            .setContract(projection.digest.asBytes())
            .setAccount(known.string("account"))
            .setClient(known.string("client"))
    if (h.account.isEmpty()) throw SyncException(SyncStatus.NOT_SIGNED_IN)
    known.optString("actor")?.let { h.actor = it }
    known.optString("syncedIdentity")?.let { h.syncedIdentity = it }
    known.optLong("cursor")?.let { h.cursor = it }
    return V1.FromDevice.newBuilder().setHello(h).build()
}

internal fun JsonElement.wire(blob: Boolean = false): V1.Value =
    V1.Value.newBuilder()
        .also { b ->
            val value = jsonPrimitive
            when {
                value is JsonNull -> Unit
                value.isString && blob -> b.blob = value.content.asBytes()
                value.isString -> b.text = value.content
                value.longOrNull != null -> b.integer = value.long
                else -> b.real = value.double
            }
        }
        .build()

internal fun V1.Value.json(): JsonPrimitive =
    when (kindCase) {
        V1.Value.KindCase.INTEGER -> JsonPrimitive(integer)
        V1.Value.KindCase.REAL -> JsonPrimitive(real)
        V1.Value.KindCase.TEXT -> JsonPrimitive(text)
        V1.Value.KindCase.BLOB -> JsonPrimitive(blob.hex())
        else -> JsonNull
    }

private fun V1.Value.cell(index: Int) =
    V1.Cell.newBuilder()
        .also { b ->
            b.column = index
            when (kindCase) {
                V1.Value.KindCase.INTEGER -> b.integer = integer
                V1.Value.KindCase.REAL -> b.real = real
                V1.Value.KindCase.TEXT -> b.text = text
                V1.Value.KindCase.BLOB -> b.blob = blob
                else -> Unit
            }
        }
        .build()

private fun entry(key: String, value: JsonPrimitive): V1.Write.Entry =
    V1.Write.Entry.newBuilder()
        .also { b ->
            b.key = key
            when {
                value is JsonNull -> Unit
                value.isString -> b.text = value.content
                value.booleanOrNull != null -> b.truth = value.boolean
                value.longOrNull != null -> b.integer = value.long
                else -> b.real = value.double
            }
        }
        .build()

private fun update(op: JsonObject, columns: List<String>, blobs: Set<String>): V1.Operation.Update {
    val result = V1.Operation.Update.newBuilder()
    op.optLong("at")?.let { result.at = it }
    for ((i, column) in columns.withIndex()) {
        for (strategy in listOf("values", "amounts", "elements", "entries", "payloads")) {
            val v = op[strategy]?.jsonObject?.get(column)?.jsonObject ?: continue
            val write = V1.Write.newBuilder().setColumn(i)
            v.optLong("on")?.let { write.on = it }
            when (strategy) {
                "values" ->
                    write.setAssign(
                        V1.Write.Assign.newBuilder()
                            .setBase(v.long("base"))
                            .setValue(v.getValue("value").wire(column in blobs))
                    )
                "amounts" -> write.setAmount(v.getValue("amount").wire())
                "elements" ->
                    write.setElements(
                        V1.Write.Elements.newBuilder()
                            .addAllAdded(v.list("added").map { it.wire() })
                            .addAllRemoved(v.list("removed").map { it.wire() })
                    )
                "entries" ->
                    write.setEntries(
                        V1.Write.Entries.newBuilder()
                            .addAllSet(
                                v.obj("set").map { (k, item) -> entry(k, item.jsonPrimitive) }
                            )
                            .addAllRemoved(v.list("removed").map { it.jsonPrimitive.content })
                    )
                "payloads" -> write.setPayload(v.string("payload").asBytes())
            }
            result.addWrites(write)
        }
    }
    return result.build()
}

internal fun push(batch: JsonObject, projection: Projection): V1.FromDevice {
    val push = V1.Push.newBuilder().setBatch(batch.long("batch"))
    for (span in batch.list("own")) {
        push.addOwn(
            V1.Span.newBuilder()
                .setAfter(span.jsonArray[0].jsonPrimitive.long)
                .setThrough(span.jsonArray[1].jsonPrimitive.long)
        )
    }
    val names = mutableMapOf<String, Int>()
    for (operation in batch.list("ops")) {
        val op = operation.jsonObject
        val table = op.string("table")
        val columns = projection.columns.getValue(table)
        val blobs = projection.blobs.getValue(table)
        val index =
            names.getOrPut(table) {
                val i = push.namesCount
                push.addNames(V1.Names.newBuilder().setTable(table).addAllColumns(columns))
                i
            }
        val write =
            V1.Operation.newBuilder()
                .setTable(index)
                .setSeq(op.long("seq"))
                .setGen(op.string("gen").asBytes())
                .setKey(V1.Key.newBuilder().addAllValues(op.list("key").map { it.wire() }))
        op.optLong("atomic")?.let { write.atomic = it }
        when (op.string("kind")) {
            "insert" -> {
                val insert = V1.Operation.Insert.newBuilder().setSeen(op.long("seen"))
                op.optLong("at")?.let { insert.at = it }
                op.optString("after")?.let { insert.after = it.asBytes() }
                op.optString("parent")?.let { insert.parent = it.asBytes() }
                for ((i, key) in columns.withIndex()) {
                    val value = op.obj("values")[key] ?: continue
                    insert.addValues(value.wire(key in blobs).cell(i))
                }
                write.setInsert(insert)
            }
            "update" -> write.setUpdate(update(op, columns, blobs))
            "delete" -> write.setDelete(V1.Operation.Delete.getDefaultInstance())
            else -> error("Unknown write in the outbox")
        }
        push.addOperations(write)
    }
    return V1.FromDevice.newBuilder().setPush(push).build()
}

internal fun V1.Change.json(names: List<V1.Names>): JsonObject = buildJsonObject {
    val definition = names[table]
    put("table", definition.table)
    put("key", JsonArray(key.valuesList.map { it.json() }))
    put("gen", gen.hex())
    val written =
        when (kindCase) {
            V1.Change.KindCase.INSERT -> {
                put("kind", "insert")
                put("arrival", insert.arrival)
                insert.written
            }
            V1.Change.KindCase.UPDATE -> {
                put("kind", "update")
                update.written
            }
            V1.Change.KindCase.DELETE -> {
                put("kind", "delete")
                return@buildJsonObject
            }
            else -> error("Expected a change")
        }
    put("gens", JsonArray(written.gensList.map { JsonPrimitive(it.hex()) }))
    put(
        "values",
        JsonObject(
            written.valuesList.associate { cell ->
                val v =
                    when (cell.valueCase) {
                        V1.Cell.ValueCase.TEXT -> JsonPrimitive(cell.text)
                        V1.Cell.ValueCase.INTEGER -> JsonPrimitive(cell.integer)
                        V1.Cell.ValueCase.REAL -> JsonPrimitive(cell.real)
                        V1.Cell.ValueCase.BLOB -> JsonPrimitive(cell.blob.hex())
                        else -> JsonNull
                    }
                definition.getColumns(cell.column) to v
            }
        ),
    )
    fun versions(list: List<V1.ColumnVersion>) =
        JsonObject(
            list.associate {
                definition.getColumns(it.column) to JsonPrimitive(it.version)
            }
        )
    put("versions", versions(written.versionsList))
    put("restarted", versions(written.restartedList))
}

internal fun V1.Changes.info(w: V1.Welcome) = buildJsonObject {
    put("actor", w.actor)
    put("identity", w.identity)
    put("version", version)
    if (hasAfter()) put("after", after)
    if (hasBatch()) {
        putJsonObject("batch") {
            put("number", batch.number)
            put("after", batch.after)
            put("version", batch.version)
        }
        putJsonArray("results") {
            for (result in resultsList) addJsonArray {
                add(result.seq)
                add(
                    when (result.outcome) {
                        V1.Result.Outcome.OUTCOME_APPLIED -> "applied"
                        V1.Result.Outcome.OUTCOME_REJECTED -> "rejected"
                        V1.Result.Outcome.OUTCOME_GONE -> "gone"
                        V1.Result.Outcome.OUTCOME_RESET -> "reset"
                        else -> error("Unknown outcome")
                    }
                )
                if (result.hasReason()) add(result.reason)
            }
        }
    }
}

internal fun V1.Page.info(table: String) = buildJsonObject {
    put("table", table)
    put("version", version)
    putJsonArray("ranges") {
        for (range in rangesList) addJsonObject {
            put("partition", range.partition.json())
            put("after", range.after)
            if (range.hasThrough()) put("through", range.through)
        }
    }
}
