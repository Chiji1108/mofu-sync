package dev.mofusync

import androidx.sqlite.SQLiteConnection
import androidx.sqlite.driver.bundled.BundledSQLiteDriver
import androidx.sqlite.driver.bundled.SQLITE_OPEN_READONLY
import java.io.File
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import kotlinx.serialization.json.*

class DifferentAccount :
    IllegalStateException("This database belongs to another identity. Open a file per account.")

class PendingChanges(val writes: Long, val uploads: Long) :
    IllegalStateException("This device has $writes unconfirmed writes and $uploads uploads.")

class OutOfStep : IllegalStateException("The device needs a fresh snapshot.")

data class Pending(
    val count: Long,
    val uploads: Long,
    val version: Long?,
    internal val last: Long,
) {
    val isEmpty
        get() = count == 0L && uploads == 0L
}

data class HeldRange(val after: Long, val through: Long?) {
    val hasOlder
        get() = after > 0

    val hasNewer
        get() = through != null
}

enum class Failure {
    REJECTED,
    ROW_DELETED,
    NOT_SENT,
    UNKNOWN,
}

data class FailedChange(
    val id: Long,
    val actor: String,
    val table: String,
    val change: String,
    val key: JsonObject,
    val values: JsonObject?,
    val failure: Failure,
    val reason: String?,
)

internal class Projection(d: JsonObject) {
    init {
        require(d.long("format") == 1L) { "Unsupported contract version" }
    }

    val digest = d.string("digest")
    private val manifest = d.obj("manifest")
    val name = manifest.string("actor")
    val tables =
        manifest.list("tables").map(JsonElement::jsonObject).associateBy { it.string("name") }
    val columns = tables.mapValues { (_, t) ->
        t.list("columns").map { it.jsonObject.string("name") }
    }
    val blobs = tables.mapValues { (_, t) ->
        t.list("columns")
            .map(JsonElement::jsonObject)
            .filter { it.string("type") == "blob" }
            .map { it.string("name") }
            .toSet()
    }
}

private val cache = ConcurrentHashMap<String, List<String>>()

internal fun scripts(name: String): List<String> =
    cache.computeIfAbsent(name) {
        val stream =
            checkNotNull(MofuSchema::class.java.getResourceAsStream("/mofu/$it.sql")) {
                "Missing Mofu SQL resource $it"
            }
        stream.bufferedReader().use { reader -> reader.readText().trim().split("\n-- next\n") }
    }

internal fun script(name: String) = scripts(name).single()

private val placeholder = Regex("""\{\{(\w+)\}\}""")

private class Plan(private val row: MofuRow) {
    private fun render(text: String) = placeholder.replace(text) { row.text(it.groupValues[1]) }

    val kind = row.text("kind")
    val name = row.text("tbl")
    val look = render(script("look"))
    val delete = render(script("show-delete"))
    val update = row["updates"]?.let { render(script("show-update")) }
    val insert = render(script("show-insert"))
    val triggers = scripts("triggers").map(::render)
    val check = render(script("check-existing"))
}

/**
 * A single serialized connection. Persistent triggers work on every connection, including an app
 * widget which has no client or token.
 */
internal class Storage
private constructor(
    private val connection: SQLiteConnection,
    schema: MofuSchema,
    identity: String?,
    val shared: Boolean,
    val readOnly: Boolean,
    replica: Replica?,
    recoverCopy: Boolean,
) : AutoCloseable {
    private val config = parse(schema.json).jsonObject
    val definitions =
        config.list("definitions").map { Projection(it.jsonObject) }.associateBy { it.name }
    private val plans: List<Plan>
    var hasSyncStorage = false
        private set

    companion object {
        fun open(
            file: File?,
            schema: MofuSchema,
            identity: String?,
            shared: Boolean,
            readOnly: Boolean,
            markerFile: File?,
            recoverCopy: Boolean,
        ): Storage {
            val path = file?.absolutePath ?: ":memory:"
            val replica = file?.let { Replica(markerFile ?: File(path + ".mofu-replica")) }
            val driver = BundledSQLiteDriver()
            val db = if (readOnly) driver.open(path, SQLITE_OPEN_READONLY) else driver.open(path)
            try {
                return Storage(db, schema, identity, shared, readOnly, replica, recoverCopy)
            } catch (e: Throwable) {
                db.close()
                throw e
            }
        }
    }

    init {
        require(config.obj("schema").long("version") == 1L) { "Unsupported Mofu schema version" }
        run("PRAGMA busy_timeout=5000")
        if (!readOnly) run("PRAGMA journal_mode=WAL")
        run("PRAGMA foreign_keys=ON")
        plans =
            if (shared)
                transaction(snapshot = true) {
                    verify(identity)
                    check(definitions.isEmpty() || hasSyncStorage) { "Open the database with the main app first" }
                    if (hasSyncStorage) replica?.checkShared(this)
                    emptyList()
                }
            else
                transaction {
                    val installed = install(schema, identity)
                    if (hasSyncStorage) replica?.bind(this, recoverCopy) { restart(installed) }
                    installed
                }
    }

    private fun verify(identity: String?): Boolean {
        val exists = run("SELECT 1 FROM sqlite_schema WHERE name='mofu_catalog'").isNotEmpty()
        if (exists) {
            val row = run("SELECT abi,revision,account,client FROM mofu_catalog,mofu_client").single()
            check(row.long("abi") == 1L)
            hasSyncStorage = row.text("client").isNotEmpty()
            if (shared)
                check(
                    row.text("revision") ==
                        config.list("migrations").last().jsonObject.string("checksum")
                ) {
                    "Open the database with the main app to migrate it first"
                }
            if (
                !identity.isNullOrEmpty() &&
                    row.text("account").isNotEmpty() &&
                    row.text("account") != identity
            )
                throw DifferentAccount()
        } else {
            check(!shared) { "Open this database in the main app first" }
            check(run("SELECT 1 FROM sqlite_schema WHERE name GLOB 'mofu_*'").isEmpty()) {
                "Unrecognized Mofu storage. Choose a separate file."
            }
        }
        return exists
    }

    private fun install(schema: MofuSchema, identity: String?): List<Plan> {
        val exists = verify(identity)
        for (s in scripts("catalog")) run(s)
        val migrations = config.list("migrations").map(JsonElement::jsonObject)
        val applied = run("SELECT name,checksum FROM mofu_migrations ORDER BY name")
        for ((i, row) in applied.withIndex()) {
            val step = migrations.getOrNull(i)
            check(
                step != null &&
                    step.string("name") == row.text("name") &&
                    step.string("checksum") == row.text("checksum")
            ) {
                "Newer or different migration at " + row.text("name")
            }
        }
        if (exists) for (trigger in run(script("owned"))) run(trigger.text("statement"))
        for (step in migrations.drop(applied.size)) {
            val action =
                step["baseline"]?.let {
                    run(script("adopt"), listOf(it.toString())).single().text("action")
                }
            check(action != "mismatch") { "SQLite schema differs from import baseline" }
            if (action != "adopt") for (s in step.list("statements")) run(s.jsonPrimitive.content)
            run(script("migrate"), listOf(step.string("name"), step.string("checksum")))
        }
        hasSyncStorage = hasSyncStorage || definitions.isNotEmpty()
        val client = if (hasSyncStorage) UUID.randomUUID().toString() else ""
        val claim = scripts("claim")
        run(claim[0], listOf(client, identity.orEmpty()))
        run(claim[1], listOf(identity.orEmpty()))
        val plans = if (hasSyncStorage) installSync(schema) else emptyList()
        for (trigger in run(script("observe"), listOf(schema.json))) run(trigger.text("statement"))
        run(
            "INSERT OR REPLACE INTO mofu_catalog VALUES(1,1,?)",
            listOf(migrations.last().string("checksum")),
        )
        return plans
    }

    private fun installSync(schema: MofuSchema): List<Plan> {
        for (s in scripts("schema")) run(s)
        for (s in scripts("define")) run(s, if ("?1" in s) listOf(schema.json) else emptyList())
        run("CREATE VIEW mofu_columns AS " + script("columns"))
        run(script("validate")).firstOrNull()?.let { error(it.text("error")) }
        for (name in listOf("capture", "confirm", "writes", "replay")) run(script(name))
        val plans = run(script("plan")).map(::Plan)
        for (plan in plans) {
            check(run(plan.check).isEmpty()) {
                "Rows in ${plan.name} already name an actor. Assign it after opening Mofu to import them."
            }
            for (s in plan.triggers) run(s)
        }
        return plans
    }

    fun runInTransaction(statement: String, args: List<Any?>): List<MofuRow> {
        check(connection.inTransaction()) { "SQLite rolled back the transaction" }
        statement.checkStatement()
        return run(statement, args)
    }

    fun run(sql: String, args: List<Any?> = emptyList()): List<MofuRow> =
        connection.prepare(sql).use { stmt ->
            for ((i, value) in args.withIndex()) {
                val n = i + 1
                when (value) {
                    null -> stmt.bindNull(n)
                    is String -> stmt.bindText(n, value)
                    is Long -> stmt.bindLong(n, value)
                    is Int -> stmt.bindInt(n, value)
                    is Boolean -> stmt.bindBoolean(n, value)
                    is Double -> stmt.bindDouble(n, value)
                    is ByteArray -> stmt.bindBlob(n, value)
                    else -> error("Unsupported SQLite parameter $n")
                }
            }
            buildList {
                var names: List<String>? = null
                while (stmt.step()) {
                    val columns = names ?: stmt.getColumnNames().also { names = it }
                    add(
                        MofuRow(
                            columns,
                            columns.indices.map { i ->
                                when (stmt.getColumnType(i)) {
                                    1 -> stmt.getLong(i)
                                    2 -> stmt.getDouble(i)
                                    3 -> stmt.getText(i)
                                    4 -> stmt.getBlob(i)
                                    else -> null
                                }
                            },
                        )
                    )
                }
            }
        }

    fun <T> transaction(snapshot: Boolean = false, body: Storage.() -> T): T {
        check(!readOnly || snapshot) { "Database is read-only" }
        run(if (snapshot) "BEGIN DEFERRED" else "BEGIN IMMEDIATE")
        try {
            val result = body()
            run("COMMIT")
            return result
        } catch (e: Throwable) {
            runCatching { run("ROLLBACK") }
            if (e is RuntimeException && e.message.orEmpty().contains("mofu: out of step"))
                throw OutOfStep()
            throw e
        }
    }

    fun pending(name: String): Pending =
        with(parse(run(script("pending"), listOf(name)).single().text("message")).jsonObject) {
            Pending(long("count"), long("uploads"), optLong("version"), long("last"))
        }

    fun ranges(name: String, table: String, partition: JsonPrimitive): List<HeldRange> {
        val row = run(script("range"), listOf(name, table, partition.toString())).single()
        return parse(row.text("message")).jsonArray.map {
            HeldRange(it.jsonArray[0].jsonPrimitive.long, it.jsonArray[1].jsonPrimitive.longOrNull)
        }
    }

    fun hello(name: String): JsonObject = transaction {
        check(!shared) { "Use the main app connection to sync." }
        val queries = scripts("hello")
        for (s in queries.dropLast(1)) run(s, listOf(name))
        parse(run(queries.last(), listOf(name)).single().text("message")).jsonObject
    }

    fun batch(name: String): JsonObject? = transaction {
        val queries = scripts("batch")
        run(queries.first(), listOf(name))
        run(queries.last(), listOf(name)).firstOrNull()?.let {
            parse(it.text("message")).jsonObject
        }
    }

    fun restore() = transaction { restart(plans) }

    private fun restart(installed: List<Plan>) {
        if (!hasSyncStorage) return
        for (row in run("SELECT name FROM mofu_actors")) applyPass(
            row.text("name"),
            "copy",
            JsonObject(emptyMap()),
            installed,
        )
        run(script("file-restore"))
        run("UPDATE mofu_client SET client=?", listOf(UUID.randomUUID().toString()))
    }

    fun remove(name: String, discardChanges: Boolean) = transaction {
        val p = pending(name)
        if (!discardChanges && !p.isEmpty) throw PendingChanges(p.count, p.uploads)
        run(
            "INSERT OR IGNORE INTO mofu_actors(name,last_batch) SELECT ?,seq FROM mofu_client",
            listOf(name),
        )
        applyPass(name, "remove", JsonObject(emptyMap()))
    }

    fun receive(
        name: String,
        mode: String,
        info: JsonObject,
        changes: JsonArray,
        more: Boolean = false,
    ) = try {
        transaction {
            val cursor =
                run("SELECT cursor FROM mofu_actors WHERE name=?", listOf(name)).firstOrNull()
                    ?: throw OutOfStep()
            if (
                mode == "changes" && cursor["cursor"] != info.optLong("after") ||
                    mode == "page" && cursor["cursor"] != info.long("version")
            )
                throw OutOfStep()
            run(script("stage"), listOf(name, changes.toString()))
            if (!more) applyPass(name, mode, info)
        }
    } catch (e: RuntimeException) {
        // BundledSQLiteDriver throws androidx.sqlite.SQLiteException on JVM
        // and android.database.SQLException on Android. Both expose the
        // extended SQLite result code only in the driver message prefix.
        val code =
            e.message
                ?.takeIf { it.startsWith("Error code: ") }
                ?.removePrefix("Error code: ")
                ?.substringBefore(", message: ", "")
                ?.toIntOrNull()
        if (code != null && (code and 0xff) == 19) {
            throw SyncException(SyncStatus.LOCAL_CONFLICT).also { it.initCause(e) }
        }
        throw e
    }

    private fun applyPass(
        name: String,
        mode: String,
        info: JsonObject,
        installed: List<Plan> = plans,
    ) {
        val tables = installed.filter { it.kind == name.substringBefore('/') }
        val begin = scripts("begin")
        run(begin[0])
        run(begin[1], listOf(name, mode, info.toString()))
        for (s in scripts("answer")) run(s)
        if (mode == "page") run(script("ranges"))
        for (t in tables) run(t.look)
        for (s in scripts("apply")) run(s)
        for (t in tables.asReversed()) run(t.delete)
        for (t in tables) {
            t.update?.let { run(it) }
            run(t.insert)
        }
        for (s in scripts("finish")) run(s)
    }

    override fun close() = connection.close()
}
