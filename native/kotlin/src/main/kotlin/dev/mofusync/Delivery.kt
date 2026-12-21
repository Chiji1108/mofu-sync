package dev.mofusync

import kotlinx.serialization.json.*

/**
 * Confirmation of a currently stored row is independent of unresolved failures of previous edits.
 * An absent row might be outside held pages.
 */
data class RecordStatus(val pending: Long, val arrival: Long?, val failures: List<FailedChange>) {
    val isConfirmed
        get() = pending == 0L && arrival != null
}

internal fun JsonObject.failure(id: Long): FailedChange {
    val failure =
        when (string("failure")) {
            "rowDeleted" -> Failure.ROW_DELETED
            "rejected" -> Failure.REJECTED
            "notSent" -> Failure.NOT_SENT
            else -> Failure.UNKNOWN
        }
    return FailedChange(
        id,
        string("actor"),
        string("table"),
        string("change"),
        obj("key"),
        this["values"] as? JsonObject,
        failure,
        optString("reason"),
    )
}

fun <R> MofuReader.status(table: MofuTable<R>, key: MofuKey<R>): RecordStatus {
    val actor = requireNotNull(scope) { "Use an actor scope for record status" }
    actor.validate(table)
    require(
        key.values.isNotEmpty() &&
            key.values.none { it == null } &&
            key.values.size == table.keyOfTable.count { it != table.actorOfTable }
    )
    val query = script("record").replace("{{keys}}", key.values.joinToString(",") { "?" })
    val args = listOf(actor.kind.name + "/" + actor.id, table.nameOfTable) + key.values
    val json =
        parse(
                metadata(query, args, "mofu_rows", "mofu_outbox", "mofu_outcomes", "mofu_schema")
                    .single()
                    .text("message")
            )
            .jsonObject
    return RecordStatus(
        json.long("pending"),
        json.optLong("arrival"),
        json.list("failures").map {
            it.jsonObject.failure(it.jsonObject.long("id"))
        },
    )
}

suspend fun <R> MofuScope.status(table: MofuTable<R>, key: MofuKey<R>) = fetch {
    status(table, key)
}

fun <R> MofuScope.watchStatus(table: MofuTable<R>, key: MofuKey<R>) = watch { status(table, key) }

/**
 * Apply a correction and consume this issue atomically. Repeated calls with an already handled
 * change return false without running the block.
 */
suspend fun MofuScope.resolve(
    issue: FailedChange,
    correct: MofuTransaction.() -> Unit = {},
): Boolean {
    require(issue.actor == kind.name + "/" + id) {
        "The failed change belongs to a different actor"
    }
    return write {
        val row =
            sql(
                    "SELECT outcome FROM mofu_outcomes WHERE id=? AND outcome ->> 'actor'=?",
                    listOf(issue.id, issue.actor),
                )
                .singleOrNull() ?: return@write false
        require(parse(row.text("outcome")).jsonObject.failure(issue.id) == issue)
        execute("DELETE FROM mofu_outcomes WHERE id=?", listOf(issue.id))
        correct()
        true
    }
}
