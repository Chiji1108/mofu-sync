package dev.mofusync

import java.io.File
import java.io.IOException
import java.nio.file.Files
import java.nio.file.NoSuchFileException
import java.nio.file.StandardOpenOption.CREATE_NEW
import java.util.UUID

class ReplicaChanged :
    IllegalStateException(
        "The replica marker is missing or different. Keep a backup and open with recoverCopy = true to quarantine pending writes."
    )

/** A local copy detector, independent of the installation credential used for authorization. */
internal class Replica(file: File) {
    private val path = file.toPath()

    private fun read(): String? {
        return try {
            if (Files.size(path) != 43L)
                throw IOException("Invalid replica marker. Verify its path.")
            val raw = Files.readAllBytes(path).toString(Charsets.US_ASCII)
            if (
                !raw.startsWith("mofu:1:") || raw.drop(7) != UUID.fromString(raw.drop(7)).toString()
            )
                throw IOException("Invalid replica marker. Restore the original marker.")
            raw
        } catch (missing: NoSuchFileException) {
            null
        } catch (invalid: IllegalArgumentException) {
            throw IOException("Invalid replica marker. Restore the original marker.", invalid)
        }
    }

    private fun expected(db: Storage) =
        db.run("SELECT marker FROM mofu_replica").firstOrNull()?.text("marker")

    fun checkShared(db: Storage) {
        val token = expected(db) ?: throw ReplicaChanged()
        if (token != read()) throw ReplicaChanged()
    }

    /**
     * The caller holds SQLite's write lock. A marker written just before an aborted first open can
     * safely be reused by a later attempt.
     */
    fun bind(db: Storage, recover: Boolean, reset: () -> Unit) {
        val stored = expected(db)
        val actual = read()
        if (stored != null) {
            if (actual == stored) return
            if (!recover) throw ReplicaChanged()
        }
        val value = actual ?: "mofu:1:" + UUID.randomUUID()
        if (actual == null) Files.write(path, value.toByteArray(Charsets.US_ASCII), CREATE_NEW)
        if (stored != null) reset()
        db.run("INSERT OR REPLACE INTO mofu_replica VALUES(1,?)", listOf(value))
    }
}
