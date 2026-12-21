package dev.mofusync

import dev.mofusync.calendar.*
import java.time.Instant
import java.time.LocalDate
import java.time.LocalTime
import java.util.concurrent.atomic.AtomicInteger
import kotlin.io.path.createTempDirectory
import kotlin.test.*
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*

class CalendarTest {
    private val date = LocalDate.of(2024, 2, 29)
    private val shift = PatternsRow(PatternID.random(), "Morning", LocalTime.of(8, 30))
    private val day = DaysRow(DayID.random(), date, shift.id, Instant.ofEpochMilli(-123))

    @Test
    fun nestedRelationsPageParentsAndWatchTheLastTable() = runBlocking {
        withTimeout(10_000) {
            MofuDatabase.open(Sync.schema).use { db ->
                val home = db.account("mine")
                val other = db.account("Mine")
                val person = CoworkerID.random()
                home.insert(Patterns, shift)
                home.insert(Patterns, shift.copy(id = PatternID.random(), label = "Evening"))
                home.insert(Days, day)
                home.insert(Days, day.copy(id = DayID.random(), date = date.plusDays(1)))
                home.insertAssignments(day.id, person, "Lead")
                other.insertAssignments(day.id, person, "Private")
                other.insertCoworkers(person, "Secret")

                val crew = Assignments.dayRelation.including(Assignments.coworkerRelation)
                val shifts = Days.patternRelation.includingMany(crew)
                val query = home.from(Patterns).orderBy(Patterns.label.desc())
                val page = query.limit(1).includeMany(shifts)
                val first = assertNotNull(page.first())
                assertEquals(shift.id, first.row.id)
                assertEquals(2, first.children.size)
                val entry = first.children.flatMap { it.children }.single()
                assertEquals("Lead", entry.row.role)
                assertEquals(Related.Unavailable(person), entry.related)
                assertEquals(0, query.limit(1, 1).includeMany(shifts).first()?.children?.size)
                assertNull(query.limit(0).includeMany(shifts).first())
                val counts = query.includeMany(Days.patternRelation).all().map { it.children.size }
                assertEquals(listOf(2, 0), counts)
                assertEquals(listOf(first), home.fetch { all(page) })
                assertFails { other.fetch { all(page) } }
                val changes = page.watch().produceIn(this)
                try {
                    assertEquals(listOf(first), changes.receive())
                    other.from(Coworkers).where(Coworkers.id eq person).delete()
                    home.insertCoworkers(person, "Ada")
                    val updated = changes.receive().single().children.flatMap { it.children }.single()
                    assertEquals(Related.Loaded(home.from(Coworkers).first()!!), updated.related)
                } finally {
                    changes.cancel()
                }
            }
        }
    }

    @Test
    fun observesOneSnapshotPerCommit() = runBlocking {
        val folder = createTempDirectory("mofu").toFile()
        try {
            withTimeout(10_000) {
                val file = folder.resolve("data.db")
                MofuDatabase.open(Sync.schema, file, "demo").use { db ->
                    val calls = AtomicInteger()
                    val mine = db.account("one")
                    val theirs = db.account("two")
                    val snapshots =
                        mine
                            .watch {
                                calls.incrementAndGet()
                                val days = from(Days).where(Days.date eq date)
                                all(days.include(Days.patternRelation)) to count(from(Repeats))
                            }
                            .produceIn(this)
                    try {
                        assertTrue(snapshots.receive().first.isEmpty())
                        mine.insert(Coworkers, CoworkersRow(CoworkerID.random(), "Ann"))
                        mine.atomic {
                            insert(Days, day)
                            insert(Repeats, RepeatsRow(RepeatID.random(), shift.id, date, 7))
                        }
                        val (rows, repeats) = snapshots.receive()
                        assertEquals(2, calls.get())
                        assertEquals(1L, repeats)
                        assertEquals(day.copy(account = "one"), rows.single().row)
                        assertEquals(Related.Unavailable(shift.id), rows.single().related)
                        assertEquals(0L, theirs.from(Days).watchCount().first())
                        assertNull(theirs.from(Days).watchFirst().first())
                        theirs.insert(Patterns, shift)
                        val query = mine.from(Days).include(Days.patternRelation)
                        assertEquals(rows, query.all())
                        theirs.from(Patterns).where(Patterns.id eq shift.id).delete()
                        MofuDatabase.shared(Sync.schema, file, "demo", readOnly = false).use {
                            widget ->
                            widget.account("one").insert(Patterns, shift)
                        }
                        val loaded = snapshots.receive().first.single()
                        assertEquals(Related.Loaded(shift.copy(account = "one")), loaded.related)
                        assertEquals(loaded, query.watchFirst().first())
                        assertEquals(ShiftKind.WORK, shift.kind)
                        assertNull(mine.from(Days).limit(0).include(Days.patternRelation).first())
                        assertFails {
                            mine.from(Days).where(Days.id eq day.id).update(Days.account.set("two"))
                        }
                        assertFails {
                            theirs.insert(Days, day.copy(id = DayID.random(), account = "one"))
                        }
                        assertFails { mine.fetch { sql("COMMIT") } }
                        assertFails { mine.fetch { sql("WITH q AS (SELECT 1) DELETE FROM days") } }
                        assertFails { mine.fetch { all(db.from(Days)) } }
                        mine.from(Days).where(Days.id eq day.id).update(Days.pattern.set(null))
                        assertEquals(Related.None, snapshots.receive().first.single().related)
                    } finally {
                        snapshots.cancel()
                    }
                }
            }
        } finally {
            folder.deleteRecursively()
        }
        Unit
    }

    @Test
    fun typedBoundaries() {
        assertFails { PatternID("") }
        assertFails { DayID("\u0000") }
        assertFails { DayID("\uD800") }
        assertFails { Days.date.bind(LocalDate.of(0, 1, 1)) }
        assertFails { Patterns.start.bind(LocalTime.ofNanoOfDay(1)) }
        assertFails { Days.updatedAt.bind(Instant.ofEpochMilli(-62_135_596_800_001)) }
        assertEquals("2024-02-29", Days.date.bind(date))
        assertEquals("08:30:00", Patterns.start.bind(shift.start))
    }

    @Test
    fun calendarRoundTrip() = runBlocking {
        val server = System.getenv("MOFU_CALENDAR") ?: return@runBlocking
        MofuDatabase.open(Sync.schema, identity = "demo").use { db ->
            val account = MofuClient(db, server) { "local-calendar" }.account("demo")
            account.sync()
            val query = account.from(Days).include(Days.patternRelation)
            val partial = query.all().single()
            val id = PatternID("morning")
            assertEquals(Related.Unavailable(id), partial.related)
            assertEquals(LocalDate.of(2024, 3, 1), partial.row.date)
            assertEquals(Instant.ofEpochMilli(-123), partial.row.updatedAt)
            assertNull(partial.row.reminder)
            assertFailsWith<IllegalArgumentException> {
                db.account("other").loadMissing(Days.patternRelation, listOf(partial))
            }
            assertEquals(1, account.loadMissing(Days.patternRelation, listOf(partial, partial)))
            assertEquals(0, account.loadMissing(Days.patternRelation, query.all()))
            val value = (query.all().single().related as Related.Loaded).value
            assertEquals(ShiftKind.LEAVE, value.kind)
            assertEquals(shift.start, value.start)
            account.atomic {
                update(
                    from(Patterns).where(Patterns.id eq id),
                    Patterns.start.set(LocalTime.of(13, 15)),
                )
                update(
                    from(Days).where(Days.id eq partial.row.id),
                    Days.updatedAt.set(Instant.ofEpochMilli(123)),
                )
            }
            account.sync()
        }
    }

    @Test
    fun computedUpdatesCheckTheResult() = runBlocking {
        MofuDatabase.open(Sync.schema).use { db ->
            val id = RepeatID.random()
            db.insert(Repeats.input(id, PatternID.random(), LocalDate.of(2026, 1, 1), 2))
            val row = db.from(Repeats).where(Repeats.id eq id)
            row.update(Repeats.intervalDays.add(-1))
            val error = assertFailsWith<MofuValidationException> { row.updateReturning(Repeats.intervalDays.add(-1)) }
            assertEquals(MofuValidationIssue("repeats", "intervalDays", "exclusiveMinimum", 0.0), error.issues.single())
            assertEquals(1L, row.first()?.intervalDays)
        }
    }
}
