package dev.mofusync

import java.time.Instant
import java.time.LocalDate
import java.time.LocalTime
import java.time.format.DateTimeFormatter

private val clock = DateTimeFormatter.ofPattern("HH:mm:ss", java.util.Locale.ROOT)

val Codecs.dateOnly: Codec<LocalDate>
    get() =
        Codec(
            {
                require(it.year in 1..9999)
                it.toString()
            },
            { raw ->
                LocalDate.parse(raw as String).also {
                    require(it.year in 1..9999 && it.toString() == raw)
                }
            },
        )

val Codecs.timeOnly: Codec<LocalTime>
    get() =
        Codec(
            {
                require(it.nano == 0) { "timeOnly is precise to the second" }
                it.format(clock)
            },
            { raw -> LocalTime.parse(raw as String).also { require(it.format(clock) == raw) } },
        )

private fun millis(n: Long): Long {
    require(n in -62_135_596_800_000L..253_402_300_799_999L) { "Instant out of range" }
    return n
}

val Codecs.instant: Codec<Instant>
    get() = Codec({ millis(it.toEpochMilli()) }, { Instant.ofEpochMilli(millis(it as Long)) })
