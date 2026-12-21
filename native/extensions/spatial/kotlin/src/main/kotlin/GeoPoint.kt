package dev.mofusync.spatial

import dev.mofusync.*
import kotlin.math.*
import kotlinx.serialization.json.Json

private const val RADIUS = 6371008.8
private const val RAD = PI / 180

/** Coordinates in degrees, spherical distances in metres. */
data class GeoPoint(val latitude: Double, val longitude: Double) {
    init {
        require(abs(latitude) <= 90 && abs(longitude) <= 180)
    }

    internal val vector
        get() =
            listOf(
                cos(latitude * RAD) * cos(longitude * RAD),
                cos(latitude * RAD) * sin(longitude * RAD),
                sin(latitude * RAD),
            )

    fun distanceTo(other: GeoPoint): Double {
        val squared = vector.zip(other.vector).sumOf { (a, b) -> (a - b) * (a - b) }
        return 2 * RADIUS * asin(min(1.0, sqrt(squared) / 2))
    }

    companion object {
        val codec =
            Codec<GeoPoint>(
                { Json.encodeToString(listOf(it.longitude, it.latitude) + it.vector) },
                { text ->
                    val p = Json.decodeFromString<List<Double>>(text as String)
                    require(p.size == 5)
                    GeoPoint(p[1], p[0]).also { point ->
                        require(point.vector.zip(p.drop(2)).all { (a, b) -> abs(a - b) <= 1e-12 })
                    }
                },
            )
    }
}

data class GeoBounds(val south: Double, val north: Double, val west: Double, val east: Double) {
    init {
        require(south in -90.0..north && north <= 90)
        require(abs(west) <= 180 && abs(east) <= 180)
    }
}

private fun term(name: String, i: Int) = "json_extract(\"${name.replace("\"", "\"\"")}\", '$[$i]')"

infix fun <R> MofuColumn<R, out GeoPoint?>.within(box: GeoBounds): MofuFilter<R> {
    val lat = term(name, 1)
    val lon = term(name, 0)
    val op = if (box.west > box.east) "OR" else "AND"
    return predicate(
        "$lat BETWEEN ? AND ? AND ($lon >= ? $op $lon <= ?)",
        listOf(box.south, box.north, box.west, box.east),
    )
}

fun <R> MofuColumn<R, out GeoPoint?>.near(center: GeoPoint, metres: Double): MofuFilter<R> {
    require(metres.isFinite() && metres >= 0)
    val angle = min(PI, metres / RADIUS)
    val arc = angle / RAD + 1e-12
    val squared =
        (2..4).joinToString(" + ") { i ->
            val c = term(name, i)
            "($c - ?) * ($c - ?)"
        }
    return predicate(
        term(name, 1) + " BETWEEN ? AND ? AND $squared <= ?",
        listOf(center.latitude - arc, center.latitude + arc) +
            center.vector.flatMap { listOf(it, it) } +
            (2 * sin(angle / 2) + 2e-12).pow(2),
    )
}
