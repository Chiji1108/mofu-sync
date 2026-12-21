package dev.mofusync

import java.io.IOException
import java.util.UUID
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.json.*
import mofu.v1.Sync as V1
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody

private const val PART_BYTES = 8_388_608
private const val DEFAULT_LIMIT = 32L * 1024 * 1024
private val fileId = Regex("[0-9a-f]{32}")
private val MofuScope.owner
    get() = "${kind.name}/$id"

enum class AttachmentFailure {
    PENDING,
    UNAVAILABLE,
    EXCEEDS_LIMIT,
}

class AttachmentException(val failure: AttachmentFailure) : IOException("Attachment $failure")

data class MofuUpload(val id: String, val size: Long, val sent: Long, val rejected: Rejection?) {
    enum class Rejection {
        TOO_LARGE,
        ID_TAKEN,
        RESTORED,
    }
}

private class Sending(row: MofuRow) {
    val id = row.text("id")
    val size = row.long("size")
    val type = row.text("type")
    val upload = row["upload"] as String?
    val marks = parse(row.text("marks")).jsonArray.map { it.jsonPrimitive.content }
    val status =
        MofuUpload(
            id,
            size,
            minOf(size, marks.size.toLong() * PART_BYTES),
            when (row.text("state")) {
                "idTaken" -> MofuUpload.Rejection.ID_TAKEN
                "tooLarge" -> MofuUpload.Rejection.TOO_LARGE
                "restored" -> MofuUpload.Rejection.RESTORED
                "unsent" -> null
                else -> error("Invalid attachment state")
            },
        )
}

private fun MofuAttachment.check(limit: Long) {
    require(
        fileId.matches(id) &&
            size in 1..83_886_080_000L &&
            (Codecs.attachment.encode(this) as String).toByteArray().size <= 4096
    ) {
        "Expected a nonempty attachment with a valid reference of at most 4096 bytes"
    }
    if (size > minOf(limit, Int.MAX_VALUE.toLong()))
        throw AttachmentException(AttachmentFailure.EXCEEDS_LIMIT)
}

/** Stage both the bytes and the row that references them in scope.write. */
fun MofuTransaction.createAttachment(
    bytes: ByteArray,
    type: String = "application/octet-stream",
    name: String? = null,
    meta: JsonElement? = null,
): MofuAttachment {
    val owner = requireNotNull(scope) { "Use an actor scope to create attachments" }
    val file =
        MofuAttachment(
            UUID.randomUUID().toString().replace("-", ""),
            bytes.size.toLong(),
            type.ifEmpty { "application/octet-stream" },
            name,
            meta,
        )
    file.check(Long.MAX_VALUE)
    keep(file, bytes, "${owner.kind.name}/${owner.id}", true)
    return file
}

private fun MofuTransaction.keep(
    file: MofuAttachment,
    bytes: ByteArray,
    actor: String,
    made: Boolean,
) {
    execute(
        "INSERT INTO mofu_files(actor,id,size,type,made,state,touched) VALUES(?,?,?,?,?,?,unixepoch())",
        listOf(actor, file.id, file.size, file.type, made, if (made) "unsent" else "stored"),
    )
    for (start in bytes.indices step PART_BYTES) {
        val end = start + minOf(bytes.size - start, PART_BYTES)
        execute(
            "INSERT INTO mofu_file_chunks(actor,id,part,bytes) VALUES(?,?,?,?)",
            listOf(actor, file.id, start / PART_BYTES + 1, bytes.copyOfRange(start, end)),
        )
    }
}

private fun MofuScope.readUploads(): MofuRequest<List<MofuUpload>> = {
    metadata(script("uploads"), listOf(owner), "mofu_files").map { Sending(it).status }
}

suspend fun MofuScope.uploads() = fetch(readUploads())

fun MofuScope.watchUploads(): Flow<List<MofuUpload>> = watch(readUploads())

suspend fun MofuScope.localAttachment(
    file: MofuAttachment,
    maxBytes: Long = DEFAULT_LIMIT,
): ByteArray? {
    file.check(maxBytes)
    val rows = database.read(script("file-data"), listOf(owner, file.id, file.size, file.type))
    if (rows.isEmpty()) return null
    val bytes = ByteArray(file.size.toInt())
    var start = 0
    for (row in rows) {
        val part = row["bytes"] as ByteArray
        part.copyInto(bytes, start)
        start += part.size
    }
    check(start == bytes.size) { "Incomplete local attachment" }
    return bytes
}

suspend fun MofuScope.download(
    file: MofuAttachment,
    cache: Boolean = false,
    maxBytes: Long = DEFAULT_LIMIT,
): ByteArray {
    localAttachment(file, maxBytes)?.let {
        return it
    }
    val client = checkNotNull(actor) { "Use a MofuClient to download remote attachments" }
    return client.lock.withLock {
        localAttachment(file, maxBytes)?.let {
            return@withLock it
        }
        val bytes =
            client.request("GET", file.id) { response ->
                when (response.code) {
                    200 -> Unit
                    409 -> throw AttachmentException(AttachmentFailure.PENDING)
                    404 -> throw AttachmentException(AttachmentFailure.UNAVAILABLE)
                    else -> throw IOException("Download returned HTTP ${response.code}")
                }
                val source = response.body.source()
                val data = source.readByteArray(file.size)
                if (!source.exhausted()) throw IOException("Download exceeds declared size")
                data
            }
        if (cache) write { keep(file, bytes, owner, false) }
        bytes
    }
}

/** Cached, completed or rejected files can be evicted without touching live uploads. */
suspend fun MofuScope.evictAttachment(file: MofuAttachment, discardPending: Boolean = false) =
    write {
        sql(
                "DELETE FROM mofu_files WHERE actor=? AND id=? AND (state<>'unsent' OR ?) RETURNING 1",
                listOf(owner, file.id, discardPending),
            )
            .isNotEmpty()
    }

private suspend fun SyncedActor.files() = db.access {
    run(script("uploads"), listOf(name)).map(::Sending)
}

private suspend fun SyncedActor.answer(id: String, state: String, upload: String? = null) =
    db.execute(script("file-answer"), listOf(name, id, state, upload))

internal suspend fun SyncedActor.registerFiles(onlyNew: Boolean = false): Boolean {
    var visited = false
    for (file in files()) {
        if (file.status.rejected != null || (onlyNew && file.upload != null)) continue
        val attach =
            V1.Attach.newBuilder()
                .setId(file.id.asBytes())
                .setSize(file.size)
                .setMediaType(file.type)
        val reply = visit(V1.FromDevice.newBuilder().setAttach(attach).build()).attached
        visited = true
        when {
            reply == null -> throw IOException("No upload grant. Retry sync.")
            reply.stored -> answer(file.id, "stored")
            fileId.matches(reply.upload) -> answer(file.id, "unsent", reply.upload)
            reply.refused == V1.Attached.Refusal.REFUSAL_TOO_LARGE -> answer(file.id, "tooLarge")
            reply.refused == V1.Attached.Refusal.REFUSAL_TAKEN -> answer(file.id, "idTaken")
            else -> throw IOException("Invalid attachment answer")
        }
    }
    return visited
}

internal suspend fun SyncedActor.sendFiles() {
    for (file in files()) {
        val upload = file.upload ?: continue
        require(fileId.matches(file.id) && fileId.matches(upload)) { "Invalid upload path" }
        val path = "${file.id}/$upload"
        val marks = file.marks.toMutableList()
        suspend fun send(method: String, path: String, body: RequestBody): String? =
            request(method, path, body) { response ->
                when (response.code) {
                    204 -> response.header("ETag")
                    400,
                    404,
                    409 -> {
                        answer(file.id, "unsent")
                        throw IOException("Upload expired. Retry sync to start it again.")
                    }
                    else -> throw IOException("Attachment upload returned HTTP ${response.code}")
                }
            }
        while (marks.size.toLong() * PART_BYTES < file.size) {
            val part = marks.size + 1
            val row =
                db.read(
                        "SELECT bytes FROM mofu_file_chunks WHERE actor=? AND id=? AND part=?",
                        listOf(name, file.id, part),
                    )
                    .singleOrNull() ?: error("Missing attachment part")
            val body =
                (row["bytes"] as ByteArray).toRequestBody("application/octet-stream".toMediaType())
            val mark =
                send("PUT", "$path/$part", body)?.takeIf { it.isNotEmpty() }
                    ?: throw IOException("Incomplete upload receipt")
            db.execute(script("file-progress"), listOf(name, file.id, upload, part, mark))
            marks.add(mark)
        }
        send(
            "POST",
            path,
            JsonArray(marks.map(::JsonPrimitive))
                .toString()
                .toRequestBody("application/json".toMediaType()),
        )
        answer(file.id, "stored")
    }
}
