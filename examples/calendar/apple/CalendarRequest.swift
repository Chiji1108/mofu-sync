import CalendarSchema
import MofuSync

public struct CalendarSnapshot: Equatable, Sendable {
  public let days: [MofuJoined<DaysRow, PatternsRow, PatternID>]
  public let patterns: [PatternsRow]
  public let order: [PatternOrderRow]
  public let repeats: [RepeatsRow]
  public let coworkers: [CoworkersRow]

  public static let empty = Self(days: [], patterns: [], order: [], repeats: [], coworkers: [])
}

/// The range and the actor scope identify one subscription. Changing either
/// replaces it. All six reads (including the join) use one SQLite snapshot.
public struct CalendarRequest: MofuRequest {
  public let dates: Range<MofuDate>
  public init(_ dates: Range<MofuDate>) { self.dates = dates }

  public func fetch(_ db: MofuReader) throws -> CalendarSnapshot {
    let days = Days.table
      .where(Days.date.gte(dates.lowerBound) && Days.date.lt(dates.upperBound))
      .orderBy(Days.date.asc, Days.id.asc)
      .include(Days.patternRelation)
    return try CalendarSnapshot(
      days: db.fetch(days),
      patterns: db.all(Patterns.table.orderBy(Patterns.id.asc)),
      order: db.all(PatternOrder.table.orderBy(PatternOrder.position.asc, PatternOrder.pattern.asc)),
      repeats: db.all(Repeats.table.orderBy(Repeats.first.asc, Repeats.id.asc)),
      coworkers: db.all(Coworkers.table.orderBy(Coworkers.name.asc, Coworkers.id.asc))
    )
  }
}
