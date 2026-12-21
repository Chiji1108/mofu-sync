import CalendarExample
import CalendarSchema
import Foundation
import MofuSync
import Testing

@Test(.timeLimit(.minutes(1))) func calendarPreviewsAreEditableAndIsolated() async throws {
  let first = try await SampleCalendar()
  let second = try await SampleCalendar()
  let request = CalendarRequest(first.dates)
  var stream = first.account.watch(request).makeAsyncIterator()
  let original = try #require(try await stream.next())
  let shift = try #require(original.patterns.first)
  try #require(original.days.count == 3)
  #expect(original.days[0].related == .loaded(shift))
  #expect(original.days[1].related == .none)
  let missing = try #require(original.days[2].row.pattern)
  #expect(original.days[2].related == .unavailable(missing))
  #expect(original.order.first?.pattern == shift.id)
  #expect(original.repeats.first?.pattern == shift.id)
  #expect(original.coworkers.first?.name == "Sam")

  try await first.account.from(Patterns.table).where(Patterns.id.eq(shift.id)).update(Patterns.label.set("New"))
  let edited = try #require(try await stream.next())
  let changed = try #require(edited.patterns.first)
  #expect(changed.label == "New")
  #expect(edited.days.first?.related == .loaded(changed))
  #expect(try await second.account.fetch(request).patterns.first?.label == "Morning")
}

@Test(.timeLimit(.minutes(1))) func daysAndRelatedShiftsAreScopedAndAtomic() async throws {
  let db = try MofuDatabase(schema: Sync.schema)
  let personal = try db.account("one")
  let another = try db.account("two")
  let date = try MofuDate("2024-02-29")
  let next = try MofuDate("2024-03-01")
  let time = try MofuTime("08:30:00")
  let shiftID = PatternID.random()
  let instant = Date(timeIntervalSince1970: 1.123)
  let first = DaysRow(id: .random(), date: date, updatedAt: instant)
  let second = DaysRow(id: .random(), date: next, updatedAt: instant)
  let request = CalendarRequest(date..<next)
  var snapshot = personal.watch(request).makeAsyncIterator()
  #expect(try await snapshot.next() == .empty)
  try await personal.atomic { tx in
    try tx.insert(first, into: Days.table)
    try tx.insert(second, into: Days.table)
    try tx.insert(PatternOrderRow(pattern: shiftID, position: 1), into: PatternOrder.table)
    try tx.insert(RepeatsRow(id: .random(), pattern: shiftID, first: date, intervalDays: 2), into: Repeats.table)
    try tx.insert(CoworkersRow(id: .random(), name: "Ada"), into: Coworkers.table)
  }
  let loaded = try #require(try await snapshot.next())
  #expect(loaded.days.count == 1)
  #expect(loaded.days[0].related == .none)
  #expect(loaded.days[0].row.updatedAt == instant)
  #expect(loaded.repeats.first?.first == date)
  #expect(loaded.order.first?.pattern == shiftID)
  #expect(loaded.coworkers.first?.name == "Ada")

  let shift = PatternsRow(id: shiftID, label: "Morning", start: time)
  try await another.insert(shift, into: Patterns.table)
  try await personal.from(Days.table).where(Days.id.eq(first.id)).update(Days.pattern.set(shiftID))
  let own = try #require(try await snapshot.next())
  #expect(own.patterns.isEmpty)
  #expect(own.days[0].related == .unavailable(shiftID))
  #expect(try await another.fetch(request).days.isEmpty)
  try await another.from(Patterns.table).where(Patterns.id.eq(shiftID)).delete()
  try await personal.insert(shift, into: Patterns.table)
  let complete = try #require(try await snapshot.next())
  #expect(complete.patterns[0].kind == .work)
  #expect(complete.days[0].related == .loaded(complete.patterns[0]))
  let scoped = personal.from(Days.table).where(Days.id.eq(first.id)).include(Days.patternRelation)
  #expect(try await scoped.first() == complete.days.first)
  #expect(try await personal.from(Days.table).limit(0).include(Days.patternRelation).first() == nil)
  #expect(throws: MofuError.self) { try MofuTime("24:00:00") }
  #expect(throws: MofuError.self) { try MofuDate("1900-02-29") }
  #expect(throws: MofuError.self) { try DayID("") }
}

private let calendarServer = ProcessInfo.processInfo.environment["MOFU_CALENDAR"].flatMap(URL.init(string:))

@Test(.enabled(if: calendarServer != nil), .timeLimit(.minutes(1))) func calendarRoundTrip() async throws {
  let db = try MofuDatabase(schema: Sync.schema, identity: "demo")
  let server = try #require(calendarServer)
  let client = try MofuClient(database: db, server: server) { "local-calendar" }
  let account = try client.account("demo")
  try await account.sync()
  let query = account.from(Days.table).include(Days.patternRelation)
  let partial = try #require(try await query.first())
  let morning = try PatternID("morning")
  #expect(partial.row.date == (try MofuDate("2024-02-29")))
  #expect(partial.row.updatedAt == Date(timeIntervalSince1970: -0.123))
  #expect(partial.row.reminder == nil)
  #expect(partial.related == .unavailable(morning))
  let other = try client.account("other")
  await #expect(throws: MofuError.self) { try await other.loadMissing(Days.patternRelation, in: [partial]) }
  #expect(try await account.loadMissing(Days.patternRelation, in: [partial, partial]) == 1)
  let loaded = try await query.all()
  #expect(try await account.loadMissing(Days.patternRelation, in: loaded) == 0)
  let shift = try #require(try await account.from(Patterns.table).first())
  #expect(shift.start == (try MofuTime("08:30:00")))
  #expect(try await query.first()?.related == .loaded(shift))
  try await account.atomic { tx in
    try tx.update(tx.from(Patterns.table).where(Patterns.id.eq(morning)), Patterns.kind.set(.leave))
    try tx.update(tx.from(Days.table).where(Days.id.eq(partial.row.id)), Days.date.set(try MofuDate("2024-03-01")))
  }
  try await account.sync()
}

@Test func numericChecksApplyToComputedResults() async throws {
  let db = try MofuDatabase(schema: Sync.schema)
  let id = RepeatID.random()
  let item = Repeats.input(id: id, pattern: .random(), first: try MofuDate("2026-01-01"), intervalDays: 2)
  _ = try await db.insert(item)
  let repeatRow = db.from(Repeats.table).where(Repeats.id.eq(id))
  try await repeatRow.update(Repeats.intervalDays.add(-1))
  do {
    _ = try await repeatRow.updateReturning(Repeats.intervalDays.add(-1))
    Issue.record("Expected exclusiveMinimum")
  } catch let error as MofuValidationError {
    #expect(error.issues.first?.code == "exclusiveMinimum")
    #expect(error.issues.first?.limit == 0)
  }
  #expect(try await repeatRow.first()?.intervalDays == 1)
}

@Test(.timeLimit(.minutes(1))) func reverseRelationsObserveEachLevelInOneScope() async throws {
  let db = try MofuDatabase(schema: Sync.schema)
  let home = try db.account("home")
  let other = try db.account("Home")
  let pattern = PatternID.random()
  let day = DayID.random()
  let person = CoworkerID.random()
  try await home.insertPatterns(id: pattern, label: "Morning", start: MofuTime("07:30:00"))
  try await home.insertPatterns(id: .random(), label: "Evening", start: MofuTime("17:00:00"))
  try await home.insertDays(id: day, date: MofuDate("2028-01-03"), pattern: pattern, updatedAt: Date())
  try await home.insertDays(id: .random(), date: MofuDate("2028-01-04"), pattern: pattern, updatedAt: Date())
  try await home.insertAssignments(day: day, coworker: person, role: "Lead")
  try await other.insertAssignments(day: day, coworker: person, role: "Private")
  try await other.insertCoworkers(id: person, name: "Secret")

  let crew = Assignments.dayRelation.including(Assignments.coworkerRelation)
  let shifts = Days.patternRelation.includingMany(crew)
  let query = home.from(Patterns.table).orderBy(Patterns.label.desc)
  let page = query.limit(1).includeMany(shifts)
  let result = try #require(try await page.first())
  #expect(result.row.id == pattern)
  #expect(result.children.count == 2)
  #expect(result.children.flatMap(\.children).map(\.row.role) == ["Lead"])
  #expect(result.children.flatMap(\.children).first?.related == .unavailable(person))
  #expect(try await query.limit(1, offset: 1).includeMany(shifts).first()?.children.isEmpty == true)
  #expect(try await query.limit(0).includeMany(shifts).first() == nil)
  #expect(try await query.includeMany(Days.patternRelation).all().map(\.children.count) == [2, 0])
  let request = Patterns.table.orderBy(Patterns.label.desc).limit(1).includeMany(shifts)
  #expect(try await home.fetch(request) == [result])
  var changes = page.watch().makeAsyncIterator()
  #expect(try await changes.next() == [result])
  try await other.from(Coworkers.table).where(Coworkers.id.eq(person)).delete()
  try await home.insertCoworkers(id: person, name: "Ada")
  let update = try #require(try await changes.next())
  let people = update.flatMap(\.children).flatMap(\.children)
  let ada = try #require(try await home.from(Coworkers.table).first())
  #expect(people.first?.related == .loaded(ada))
}
