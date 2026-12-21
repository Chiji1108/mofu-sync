package dev.mofusync.compose

import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.lifecycle.Lifecycle
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import dev.mofusync.MofuDatabase
import dev.mofusync.MofuStore
import dev.mofusync.calendar.*
import java.time.LocalDate
import java.time.LocalTime
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.emitAll
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.withTimeoutOrNull
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

class QueryActivity : ComponentActivity()

private data class Screen(val db: MofuDatabase, val account: String, val filter: String = "")
private data class Frame(
    val screen: Screen,
    val local: MofuQueryState<String?>,
    val count: MofuQueryState<Long>,
    val calendar: MofuQueryState<CalendarSnapshot>,
    val owner: Any,
    val connected: Boolean,
)

@RunWith(AndroidJUnit4::class)
class QueryTest {
    @Test
    fun oneQueryFollowsTheFileOrItsSelectedActor() = runBlocking {
        MofuDatabase.open(Sync.schema).use { db ->
            val morning = db.account("day")
            morning.insertPatterns(PatternID.random(), "Morning", LocalTime.of(7, 0))
            db.account("night").insertPatterns(PatternID.random(), "Night", LocalTime.of(19, 0))
            val active = mutableStateOf<MofuStore>(db)
            val frames = Channel<Pair<MofuStore, MofuQueryState<List<String>>>>(Channel.UNLIMITED)
            ActivityScenario.launch(QueryActivity::class.java).use { scenario ->
                scenario.onActivity { activity ->
                    activity.setContent {
                        MofuProvider(active.value) {
                            val store = LocalMofuStore.current
                            val labels by patternLabelsAsState()
                            val frame = store to labels
                            SideEffect { frames.trySend(frame) }
                        }
                    }
                }

                suspend fun expect(store: MofuStore, vararg labels: String) {
                    withTimeout(5_000) {
                        var first = true
                        while (true) {
                            val (owner, value) = frames.receive()
                            if (store !== owner) continue
                            if (first) assertEquals(MofuQueryState.Loading, value)
                            first = false
                            if (value is MofuQueryState.Loading) continue
                            assertEquals(MofuQueryState.Ready(labels.toList()), value)
                            break
                        }
                    }
                }

                expect(db, "Morning", "Night")
                scenario.onActivity { active.value = morning }
                expect(morning, "Morning")
                scenario.onActivity { active.value = db }
                expect(db, "Morning", "Night")
            }
        }
    }

    @Test
    fun switchAccountsFiltersAndFilesWithoutAStaleFrame() = runBlocking {
        MofuDatabase.open(Sync.schema).use { first ->
            MofuDatabase.open(Sync.schema).use { second ->
                val one = Screen(first, "Aa")
                val two = Screen(first, "BB") // Same String.hashCode(), different actor.
                val third = Screen(second, "BB")
                suspend fun seed(screen: Screen, label: String) {
                    screen.db.account(screen.account).insertPatterns(
                        PatternID.random(), label, LocalTime.of(7, 0)
                    )
                }
                seed(one, "Morning")
                seed(two, "Night")
                seed(third, "Evening")
                val active = mutableStateOf<Screen?>(one)
                val frames = Channel<Frame>(Channel.UNLIMITED)
                val effects = Channel<String>(Channel.UNLIMITED)
                val queries = Channel<String>(Channel.UNLIMITED)
                ActivityScenario.launch(QueryActivity::class.java).use { scenario ->
                    scenario.onActivity { activity ->
                        activity.setContent {
                            val screen = active.value ?: return@setContent
                            val account = screen.db.account(screen.account)
                            val filter = screen.filter
                            val label by account.queryAsState(filter) {
                                check(filter != "error") { "invalid filter" }
                                val rows = from(Patterns).orderBy(Patterns.label.asc())
                                first(if (filter == "") rows else rows.where(Patterns.label eq filter))?.label
                            }
                            MofuProvider(account) {
                                val scoped = LocalMofuScope.current
                                val owner = remember { Any() }
                                val month = LocalDate.of(2028, 1, 1)
                                val calendar by calendarAsState(month, month.plusMonths(1))
                                val connected by scoped.syncStatusAsState()
                                val count by scoped.flowAsState {
                                    flow {
                                        queries.send("start:" + scoped.id)
                                        try {
                                            emitAll(scoped.from(Patterns).watchCount())
                                        } finally {
                                            queries.trySend("stop:" + scoped.id)
                                        }
                                    }
                                }
                                scoped.HoldSync(onFailure = { throw it }) {
                                    effects.send("start:" + id)
                                    try {
                                        awaitCancellation()
                                    } finally {
                                        effects.trySend("stop:" + id)
                                    }
                                }
                                val frame = Frame(screen, label, count, calendar, owner, connected != null)
                                SideEffect { frames.trySend(frame) }
                            }
                        }
                    }
                    suspend fun move(
                        screen: Screen, label: String?, expected: Long = 1,
                        resetCount: Boolean = true,
                    ): Frame {
                        scenario.onActivity { active.value = screen }
                        var firstFrame = true
                        while (true) {
                            val next = withTimeoutOrNull(5_000) { frames.receive() }
                                ?: error("No frame for $screen (first = $firstFrame)")
                            if (next.screen != screen) continue
                            assertFalse(next.connected)
                            if (firstFrame) {
                                assertEquals(screen.toString(), MofuQueryState.Loading, next.local)
                                if (resetCount) {
                                    assertEquals(MofuQueryState.Loading, next.count)
                                    assertEquals(MofuQueryState.Loading, next.calendar)
                                }
                                firstFrame = false
                            }
                            if (next.local is MofuQueryState.Ready) assertEquals(label, next.local.value)
                            if (next.local is MofuQueryState.Failed) throw next.local.error
                            if (next.calendar is MofuQueryState.Failed) throw next.calendar.error
                            if (next.local is MofuQueryState.Ready && next.count.valueOrNull == expected &&
                                next.calendar is MofuQueryState.Ready
                            ) {
                                assertEquals(screen.account, next.calendar.value.patterns.single().account)
                                return next
                            }
                        }
                    }
                    // The new collector can start while its predecessor finishes cancellation.
                    suspend fun event(vararg expected: String) {
                        for (events in listOf(queries, effects)) {
                            val values = withTimeout(5_000) { List(expected.size) { events.receive() } }
                            assertEquals(expected.sorted(), values.sorted())
                        }
                    }

                    val personal = move(one, "Morning")
                    event("start:Aa")
                    val changed = move(two, "Night")
                    event("stop:Aa", "start:BB")
                    assertNotSame(personal.owner, changed.owner)
                    val missing = move(two.copy(filter = "absence"), null, resetCount = false)
                    assertSame(changed.owner, missing.owner)
                    scenario.onActivity { active.value = two.copy(filter = "error") }
                    withTimeout(5_000) {
                        while (frames.receive().local.errorOrNull?.message != "invalid filter") { /* await failure */ }
                    }
                    val switched = move(third, "Evening")
                    assertNotSame(switched.owner, changed.owner)
                    event("stop:BB", "start:BB")
                    scenario.moveToState(Lifecycle.State.CREATED)
                    event("stop:BB")
                    seed(third, "Afternoon")
                    scenario.moveToState(Lifecycle.State.RESUMED)
                    event("start:BB")
                    withTimeout(5_000) {
                        while (true) {
                            val frame = frames.receive()
                            if (frame.local.valueOrNull == "Afternoon" && frame.count.valueOrNull == 2L &&
                                frame.calendar.valueOrNull?.patterns?.size == 2
                            ) break
                        }
                    }
                    scenario.onActivity { active.value = null }
                    event("stop:BB")
                }
            }
        }
    }
}
