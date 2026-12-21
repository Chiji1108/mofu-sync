package dev.mofusync.orderedlist

import dev.mofusync.Codec
import dev.mofusync.operations.Log
import dev.mofusync.operations.SequenceIndex

class OrderedList private constructor(private val log: Log) {
    constructor() : this(Log())

    companion object {
        val codec =
            Codec<OrderedList>({ it.log.encode() }, { OrderedList(Log.decode(it as String)) })
    }

    data class Item(val id: String, val value: String)

    private class Placement(
        val id: String,
        var value: String,
        var position: String,
        var removed: Boolean = false,
    )

    private val visible: List<Placement>
    val items: List<Item>
        get() = visible.map { Item(it.id, it.value) }

    val values: List<String>
        get() = visible.map { it.value }

    init {
        val order = SequenceIndex<Placement>()
        val byID = mutableMapOf<String, Placement>()
        log.each { id, op ->
            require(op.size >= 2)
            val ref = op[1]
            if (op[0] == "i") {
                require(op.size == 3)
                val item = Placement(id, op[2], id)
                order.insert(id, ref, item)
                byID[id] = item
            } else {
                val item = byID.getValue(ref)
                when (op[0]) {
                    "m" -> {
                        require(op.size == 3 && order.entries[op[2]] !== item)
                        order.insert(id, op[2], item)
                        item.position = id
                    }
                    "v" -> {
                        require(op.size == 3)
                        item.value = op[2]
                    }
                    "d" -> {
                        require(op.size == 2)
                        item.removed = true
                    }
                    else -> error("Unknown list operation")
                }
            }
        }
        visible = buildList {
            order.walk { pos, item -> if (!item.removed && pos == item.position) add(item) }
        }
    }

    private fun edit(vararg parts: String) = OrderedList(log.append(parts.toList()))

    fun append(value: String) = insert(visible.size, value)

    fun insert(index: Int, value: String): OrderedList {
        require(index in 0..visible.size)
        return edit("i", visible.getOrNull(index - 1)?.position.orEmpty(), value)
    }

    fun move(id: String, to: Int): OrderedList {
        val others = visible.filter { it.id != id }
        require(others.size < visible.size && to in visible.indices)
        return edit("m", id, others.getOrNull(to - 1)?.position.orEmpty())
    }

    fun set(id: String, value: String): OrderedList {
        require(visible.any { it.id == id })
        return edit("v", id, value)
    }

    fun remove(id: String): OrderedList {
        require(visible.any { it.id == id })
        return edit("d", id)
    }

    fun merge(other: OrderedList) = OrderedList(log.merge(other.log))

    override fun equals(other: Any?) = other is OrderedList && log == other.log

    override fun hashCode() = log.hashCode()
}
