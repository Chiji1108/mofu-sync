package dev.mofusync.operations

import java.util.UUID
import kotlinx.serialization.json.Json

class Log private constructor(private val entries: Map<String, String>) {
    constructor() : this(emptyMap())

    companion object {
        private val identifier = Regex("[0-9a-f]{40}")

        fun decode(text: String) = Log(Json.decodeFromString<Map<String, String>>(text))
    }

    fun encode() = Json.encodeToString<Map<String, String>>(entries.toSortedMap())

    fun each(apply: (String, List<String>) -> Unit) {
        var clock = 0L
        for ((id, raw) in entries.toSortedMap()) {
            require(identifier.matches(id))
            val time = id.take(8).toLong(16)
            require(time in 1..clock + 1)
            clock = time
            val parts = Json.decodeFromString<List<String>>(raw)
            require(parts.isNotEmpty() && parts.all { it.toByteArray().decodeToString() == it })
            apply(id, parts)
        }
    }

    fun append(parts: List<String>): Log {
        val clock = (entries.keys.maxOrNull()?.take(8)?.toLong(16) ?: 0) + 1
        val key =
            clock.toString(16).padStart(8, '0') + UUID.randomUUID().toString().replace("-", "")
        return Log(entries + (key to Json.encodeToString(parts)))
    }

    fun merge(other: Log): Log {
        require(other.entries.all { (id, op) -> id !in entries || entries[id] == op })
        return Log(entries + other.entries)
    }

    override fun equals(other: Any?) = other is Log && entries == other.entries

    override fun hashCode() = entries.hashCode()
}

class SequenceIndex<T> {
    val entries = mutableMapOf<String, T>()
    private val children = mutableMapOf<String, MutableList<String>>()

    fun insert(id: String, parent: String, entry: T) {
        require(parent.isEmpty() || parent in entries)
        entries[id] = entry
        children.getOrPut(parent) { mutableListOf() }.add(id)
    }

    fun walk(visit: (String, T) -> Unit) {
        val stack = children[""].orEmpty().toMutableList()
        while (stack.isNotEmpty()) {
            val id = stack.removeAt(stack.lastIndex)
            visit(id, entries.getValue(id))
            children[id]?.let { stack.addAll(it) }
        }
    }
}
