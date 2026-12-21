package dev.mofusync

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive

data class ActorDelivery(
    val kind: String,
    val id: String,
    val writes: Long,
    val uploads: Long,
    val failures: Long,
    val rejectedUploads: Long,
) {
    val needsSync
        get() = writes > 0 || uploads > 0
}

data class DeliverySummary(val actors: List<ActorDelivery>) {
    val writes
        get() = actors.sumOf { it.writes }

    val uploads
        get() = actors.sumOf { it.uploads }

    val failures
        get() = actors.sumOf { it.failures }

    val rejectedUploads
        get() = actors.sumOf { it.rejectedUploads }

    val needsSync
        get() = actors.any { it.needsSync }
}

/**
 * Observing a database includes every actor. Observing a scope includes only its own changes and
 * unresolved outcomes.
 */
fun MofuReader.delivery(): DeliverySummary {
    if (!hasSyncStorage()) return DeliverySummary(emptyList())
    val filter = scope?.let { it.kind.name + "/" + it.id }
    val rows =
        metadata(script("delivery"), listOf(filter), "mofu_outbox", "mofu_outcomes", "mofu_files")
    return DeliverySummary(
        rows.map {
            ActorDelivery(
                it.text("kind"),
                it.text("id"),
                it.long("writes"),
                it.long("uploads"),
                it.long("failures"),
                it.long("rejected"),
            )
        }
    )
}

suspend fun MofuDatabase.delivery() = fetch { delivery() }

fun MofuDatabase.watchDelivery() = watch { delivery() }

suspend fun MofuScope.delivery() = fetch { delivery() }

fun MofuScope.watchDelivery() = watch { delivery() }

data class SyncAttempt(val actor: ActorDelivery, val error: Exception?)

/**
 * Run one pass per actor with work at entry. Any failed attempts can be retried without re-creating
 * the original local edits.
 */
suspend fun MofuClient.syncPending(): List<SyncAttempt> =
    database
        .delivery()
        .actors
        .filter { it.needsSync }
        .map { item ->
            currentCoroutineContext().ensureActive()
            try {
                actor(MofuActor(item.kind), item.id).sync()
                SyncAttempt(item, null)
            } catch (cancel: CancellationException) {
                throw cancel
            } catch (error: Exception) {
                currentCoroutineContext().ensureActive()
                SyncAttempt(item, error)
            }
        }
