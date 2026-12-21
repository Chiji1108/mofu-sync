package dev.mofusync.richtext

import dev.mofusync.Codec
import dev.mofusync.operations.Log
import dev.mofusync.operations.SequenceIndex

/** An immutable document. Indices count Unicode code points. */
class RichText private constructor(private val log: Log) {
    constructor() : this(Log())

    companion object {
        private val name = Regex("[a-zA-Z][a-zA-Z0-9_-]{0,62}")
        val codec = Codec<RichText>({ it.log.encode() }, { RichText(Log.decode(it as String)) })
    }

    data class Run(val text: String, val marks: Map<String, String>)

    private class Glyph(
        val id: String,
        val offset: Int,
        val code: Int,
        var marks: Map<String, String>,
    ) {
        val anchor
            get() = "$id:$offset"

        var deleted = false
    }

    private val glyphs: List<Glyph>
    val length
        get() = glyphs.size

    val text
        get() = buildString { glyphs.forEach { appendCodePoint(it.code) } }

    val runs: List<Run>
        get() = buildList {
            var start = 0
            while (start < length) {
                val marks = glyphs[start].marks
                val text = buildString {
                    while (start < glyphs.size && glyphs[start].marks == marks) appendCodePoint(
                        glyphs[start++].code
                    )
                }
                add(Run(text, marks.toMap()))
            }
        }

    init {
        val order = SequenceIndex<Glyph>()
        var work = 0
        log.each { id, op ->
            if (op[0] == "i") {
                require(op.size >= 3 && op.size % 2 == 1 && op[2].isNotEmpty())
                val marks = buildMap {
                    for (i in 3 until op.size step 2) {
                        require(name.matches(op[i]))
                        put(op[i], op[i + 1])
                    }
                }
                var parent = op[1]
                val text = op[2]
                var i = 0
                var offset = 0
                while (i < text.length) {
                    require(order.entries.size < 65536)
                    val code = text.codePointAt(i)
                    val glyph = Glyph(id, offset++, code, marks)
                    order.insert(glyph.anchor, parent, glyph)
                    parent = glyph.anchor
                    i += Character.charCount(code)
                }
            } else {
                val skip =
                    when (op[0]) {
                        "d" -> 1
                        "u" -> 2
                        "m" -> 3
                        else -> error("Unknown text operation")
                    }
                require(op.size > skip && (skip == 1 || name.matches(op[1])))
                for (span in op.drop(skip)) {
                    val args = span.split(':')
                    require(args.size == 3)
                    val start = args[1].toInt()
                    val count = args[2].toInt()
                    require(start in 0..65536 && count in 1..(65536 - start))
                    require(start.toString() == args[1] && count.toString() == args[2])
                    for (i in start until start + count) {
                        val glyph = order.entries.getValue(args[0] + ":" + i)
                        if (skip == 1) glyph.deleted = true
                        else {
                            work += glyph.marks.size + 1
                            require(work <= 1_000_000)
                            glyph.marks =
                                if (skip == 2) glyph.marks - op[1]
                                else glyph.marks + (op[1] to op[2])
                        }
                    }
                }
            }
        }
        glyphs = buildList { order.walk { _, g -> if (!g.deleted) add(g) } }
    }

    fun insert(at: Int, text: String, marks: Map<String, String>? = null): RichText {
        require(at in 0..length)
        if (text.isEmpty()) return this
        val left = glyphs.getOrNull(at - 1)
        val action = mutableListOf("i", left?.anchor.orEmpty(), text)
        for ((k, v) in (marks ?: left?.marks.orEmpty()).toSortedMap()) {
            action.add(k)
            action.add(v)
        }
        return RichText(log.append(action))
    }

    fun format(at: Int, count: Int, key: String, value: String?) =
        change(at, count, if (value == null) listOf("u", key) else listOf("m", key, value))

    fun delete(at: Int, count: Int) = change(at, count, listOf("d"))

    private fun change(at: Int, count: Int, op: List<String>): RichText {
        require(at in 0..length && count in 0..(length - at))
        if (count == 0) return this
        val parts = op.toMutableList()
        var i = at
        while (i < at + count) {
            val first = glyphs[i]
            var n = 1
            while (
                i + n < at + count &&
                    glyphs[i + n].id == first.id &&
                    glyphs[i + n].offset == first.offset + n
            ) n++
            parts.add(first.anchor + ":" + n)
            i += n
        }
        return RichText(log.append(parts))
    }

    fun merge(other: RichText) = RichText(log.merge(other.log))

    override fun equals(other: Any?) = other is RichText && log == other.log

    override fun hashCode() = log.hashCode()
}
