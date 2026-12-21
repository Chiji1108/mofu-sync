package dev.mofusync.calendar

import androidx.compose.runtime.Composable
import androidx.compose.runtime.State
import dev.mofusync.Joined
import dev.mofusync.compose.LocalMofuScope
import dev.mofusync.compose.LocalMofuStore
import dev.mofusync.compose.MofuQueryState
import dev.mofusync.compose.queryAsState
import java.time.LocalDate

data class CalendarSnapshot(
    val days: List<Joined<DaysRow, PatternsRow, PatternID>>,
    val patterns: List<PatternsRow>,
    val order: List<PatternOrderRow>,
    val repeats: List<RepeatsRow>,
    val coworkers: List<CoworkersRow>,
)

/** A database reads the whole file. An account scope filters the same request. */
@Composable
fun patternLabelsAsState(): State<MofuQueryState<List<String>>> =
    LocalMofuStore.current.queryAsState {
        all(from(Patterns).orderBy(Patterns.label.asc())).map { it.label }
    }

/** Call within MofuProvider(db.account(userID)). All lists share a snapshot. */
@Composable
fun calendarAsState(
    start: LocalDate,
    endExclusive: LocalDate,
): State<MofuQueryState<CalendarSnapshot>> {
    val account = LocalMofuScope.current
    return account.queryAsState(start, endExclusive) {
        val days = from(Days)
            .where((Days.date gte start) and (Days.date lt endExclusive))
            .orderBy(Days.date.asc(), Days.id.asc())
            .include(Days.patternRelation)
        CalendarSnapshot(
            days = all(days),
            patterns = all(from(Patterns).orderBy(Patterns.id.asc())),
            order = all(from(PatternOrder).orderBy(PatternOrder.position.asc(), PatternOrder.pattern.asc())),
            repeats = all(from(Repeats).orderBy(Repeats.first.asc(), Repeats.id.asc())),
            coworkers = all(from(Coworkers).orderBy(Coworkers.name.asc(), Coworkers.id.asc())),
        )
    }
}
