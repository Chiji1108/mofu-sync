package dev.mofusync

import kotlinx.serialization.json.*

class MofuSchema(val json: String)

data class MofuActor(val name: String)

sealed interface MofuScalar {
    data class Truth(val value: Boolean) : MofuScalar

    data object Null : MofuScalar
}

sealed interface MofuElement : MofuScalar {
    data class Text(val value: String) : MofuElement

    data class Integer(val value: Long) : MofuElement

    data class Real(val value: Double) : MofuElement
}

data class MofuAttachment(
    val id: String,
    val size: Long,
    val type: String,
    val name: String? = null,
    val meta: JsonElement? = null,
)

internal fun JsonObject.string(key: String) = getValue(key).jsonPrimitive.content

internal fun JsonObject.optString(key: String) = this[key]?.jsonPrimitive?.contentOrNull

internal fun JsonObject.long(key: String) = getValue(key).jsonPrimitive.long

internal fun JsonObject.optLong(key: String) = this[key]?.jsonPrimitive?.longOrNull

internal fun JsonObject.obj(key: String) = getValue(key).jsonObject

internal fun JsonObject.list(key: String) = getValue(key).jsonArray

internal fun parse(text: String) = Json.parseToJsonElement(text)

private fun MofuScalar.toJson(): JsonPrimitive =
    when (this) {
        is MofuScalar.Truth -> JsonPrimitive(value)
        MofuScalar.Null -> JsonNull
        is MofuElement.Integer -> JsonPrimitive(value)
        is MofuElement.Real -> JsonPrimitive(value.also { require(it.isFinite()) })
        is MofuElement.Text -> JsonPrimitive(value)
    }

private fun JsonElement.scalar(): MofuScalar {
    val v = jsonPrimitive
    if (v is JsonNull) return MofuScalar.Null
    if (v.isString) return MofuElement.Text(v.content)
    v.booleanOrNull?.let {
        return MofuScalar.Truth(it)
    }
    v.longOrNull?.let {
        return MofuElement.Integer(it)
    }
    return MofuElement.Real(v.double)
}

class Codec<T> constructor(internal val encode: (T) -> Any?, internal val decode: (Any?) -> T) {
    fun toSql(value: T): Any? = encode(value)

    fun fromSql(value: Any?): T = decode(value)

    /** Bind a checked IN list as one array of SQLite scalar values. */
    fun bindList(values: List<T>): String =
        buildJsonArray {
                for (value in values) {
                    when (val item = encode(value)) {
                        is Long -> add(item)
                        is Double -> {
                            require(item.isFinite())
                            add(item)
                        }
                        is String -> {
                            require('\u0000' !in item)
                            item.encodeToByteArray(throwOnInvalidSequence = true)
                            add(item)
                        }
                        else -> error("Expected a numeric or text IN parameter")
                    }
                }
            }
            .toString()

    fun nullable() = Codec<T?>({ v -> v?.let(encode) }, { v -> v?.let(decode) })
}

object Codecs {
    val text = Codec<String>({ it }, { it as String })
    val integer = Codec<Long>({ it }, { it as Long })
    val real =
        Codec<Double>(
            {
                require(it.isFinite())
                it
            },
            { (it as Number).toDouble() },
        )
    val boolean =
        Codec<Boolean>(
            { if (it) 1L else 0L },
            {
                when (it) {
                    0L -> false
                    1L -> true
                    else -> error("Expected a SQLite boolean")
                }
            },
        )
    val bytes = Codec<ByteArray>({ it }, { it as ByteArray })
    val counter = integer
    val set =
        Codec<List<MofuElement>>(
            { JsonArray(it.map(MofuElement::toJson)).toString() },
            { parse(it as String).jsonArray.map { item -> item.scalar() as MofuElement } },
        )
    val map =
        Codec<Map<String, MofuScalar>>(
            { JsonObject(it.mapValues { (_, v) -> v.toJson() }).toString() },
            { parse(it as String).jsonObject.mapValues { (_, v) -> v.scalar() } },
        )
    val attachment =
        Codec<MofuAttachment>(
            { v ->
                buildJsonObject {
                    put("id", v.id)
                    put("size", v.size)
                    put("type", v.type)
                    v.name?.let { put("name", it) }
                    v.meta?.let { put("meta", it) }
                }
                    .toString()
            },
            { v ->
                with(parse(v as String).jsonObject) {
                    MofuAttachment(
                        string("id"),
                        long("size"),
                        string("type"),
                        optString("name"),
                        get("meta"),
                    )
                }
            },
        )
}

class MofuRow internal constructor(val columns: List<String>, val values: List<Any?>) {
    operator fun get(name: String): Any? =
        values[columns.indexOf(name).also { require(it >= 0) { "Unknown column $name" } }]

    fun text(name: String) = get(name) as String

    fun long(name: String) = get(name) as Long

    override fun equals(other: Any?) =
        other is MofuRow &&
            columns == other.columns &&
            values.toTypedArray().contentDeepEquals(other.values.toTypedArray())

    override fun hashCode() = 31 * columns.hashCode() + values.toTypedArray().contentDeepHashCode()
}
