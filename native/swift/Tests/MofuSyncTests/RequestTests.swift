import Foundation
import NotesSchema
import SQLite3
import Testing
import os

@testable import MofuSync

// A request and its hash contain all inputs to the read. Count evaluations
// separately from emissions to catch unnecessary reads, even on equal results.
private final class Probe: Sendable, Hashable {
  private let state = OSAllocatedUnfairLock(initialState: 0)
  var reads: Int { state.withLock { $0 } }
  func increment() { state.withLock { $0 += 1 } }
  static func == (a: Probe, b: Probe) -> Bool { a === b }
  func hash(into hasher: inout Hasher) { hasher.combine(ObjectIdentifier(self)) }
}

private struct Summary: MofuRequest {
  let probe: Probe
  struct Value: Equatable, Sendable {
    let titles: [String]
    let comments: Int64
  }
  func fetch(_ db: MofuReader) throws -> Value {
    probe.increment()
    let titles = try db.all(Notes.table.orderBy(Notes.title.asc)).map(\.title)
    // When there are no notes this request does not depend on comments.
    let count = titles.isEmpty ? 0 : try db.fetch(Comments.table.count())
    return Value(titles: titles, comments: count)
  }
}

private func until(_ ready: () -> Bool) async throws {
  for _ in 0..<300 {
    if ready() { return }
    try await Task.sleep(for: .milliseconds(10))
  }
  throw MofuError.value("Expected an observable change.")
}

@Test(.timeLimit(.minutes(1))) func requestDependenciesSharingAndCancellation() async throws {
  let db = try MofuDatabase(schema: Sync.schema)
  let probe = Probe()
  let request = Summary(probe: probe)
  let one = Probe()
  let two = Probe()
  let first = Task {
    for try await _ in db.watch(request) { one.increment() }
  }
  let second = Task {
    for try await _ in db.watch(Summary(probe: probe)) { two.increment() }
  }
  defer {
    first.cancel()
    second.cancel()
  }
  try await until { one.reads == 1 && two.reads == 1 }
  #expect(probe.reads == 1)
  try await db.insert(PreferencesRow(id: 1, value: "dark"), into: Preferences.table)
  try await db.insert(CommentsRow(id: "1", note: "n", body: "earlier"), into: Comments.table)
  try await db.insert(NotesRow(id: "n", title: "first"), into: Notes.table)
  try await until { one.reads == 2 && two.reads == 2 }
  #expect(probe.reads == 2)
  // SQL updates to a dependency can compute the same projection. Neither
  // subscriber should receive a duplicate value in that case.
  try await db.execute("UPDATE notes SET starred=1")
  try await until { probe.reads == 3 }
  try await db.insert(CommentsRow(id: "2", note: "n", body: "later"), into: Comments.table)
  try await until { probe.reads == 4 && two.reads >= 3 && one.reads >= 3 }
  #expect(one.reads == 3)
  #expect(two.reads == 3)
  first.cancel()
  try await first.value
  try await db.execute("DELETE FROM notes")
  try await until { two.reads == 4 }
  #expect(one.reads == 3)
  #expect(probe.reads == 5)
  try await db.execute("DELETE FROM comments")
  try await db.insert(NotesRow(id: "b", title: "second"), into: Notes.table)
  try await until { two.reads == 5 }
  #expect(probe.reads == 6)
  second.cancel()
  try await second.value
  for _ in 0..<100 where !(await db.store.noActiveQueries()) { await Task.yield() }
  #expect(await db.store.noActiveQueries())
}

extension Store {
  fileprivate func noActiveQueries() -> Bool { requests.isEmpty }
}

private struct InterleavedRequest: MofuRequest {
  let file: URL

  func fetch(_ reader: MofuReader) throws -> [String] {
    let before = try reader.all(Notes.table).map(\.title)
    // A separate writer can commit to a WAL database during a read.
    var other: OpaquePointer?
    guard sqlite3_open(file.path, &other) == SQLITE_OK else { throw MofuError.value("Open failed") }
    defer { sqlite3_close(other) }
    let sql = "BEGIN; UPDATE notes SET title='after'; UPDATE preferences SET value='after'; COMMIT;"
    guard sqlite3_exec(other, sql, nil, nil, nil) == SQLITE_OK else {
      throw MofuError.value(String(cString: sqlite3_errmsg(other)))
    }
    let after = try reader.sql("SELECT value FROM preferences")
    return before + (try after.map { try String.read($0["value"]) })
  }
}

@Test(.timeLimit(.minutes(1))) func requestIsASingleWALSnapshot() async throws {
  let dir = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
  try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
  defer { try? FileManager.default.removeItem(at: dir) }
  let file = dir.appending(path: "db")
  let main = try MofuDatabase(schema: Sync.schema, file: file, identity: "one")
  try await main.insert(NotesRow(id: "a", title: "before"), into: Notes.table)
  try await main.insert(PreferencesRow(id: 1, value: "before"), into: Preferences.table)
  let widget = try MofuDatabase(shared: file, schema: Sync.schema, identity: "one")
  var rows = widget.watch("SELECT title,value FROM notes CROSS JOIN preferences").makeAsyncIterator()
  #expect(try await rows.next()?.first?.values == ["before", "before"])
  #expect(try await widget.fetch(InterleavedRequest(file: file)) == ["before", "before"])
  #expect(try await rows.next()?.first?.values == ["after", "after"])
  #expect(try await main.fetch(Notes.table.first())?.title == "after")
}

@Test(.timeLimit(.minutes(1))) func singleRowCountAndScopedOperations() async throws {
  let db = try MofuDatabase(schema: Sync.schema)
  for invalid in ["", ".", "..", "a\0b"] {
    await #expect(throws: MofuError.self) {
      try await db.atomic(Sync.notebook, invalid) { _ in Issue.record("Invalid actor.") }
    }
  }
  let a = try db.notebook("a")
  let b = try db.notebook("b")
  var first = a.from(Notes.table).watchFirst().makeAsyncIterator()
  var count = a.from(Notes.table).watchCount().makeAsyncIterator()
  #expect(try await first.next() == .some(nil))
  #expect(try await count.next() == 0)
  try await b.insert(NotesRow(id: "2", title: "in b"), into: Notes.table)
  await #expect(throws: MofuError.self) {
    try await a.insert(NotesRow(id: "bad", title: "wrong scope", notebook: "b"), into: Notes.table)
  }
  await #expect(throws: MofuError.self) { try await a.from(Preferences.table).all() }
  await #expect(throws: MofuError.self) { try await a.sync() }
  try await a.atomic { tx in
    try tx.insert(NotesRow(id: "1", title: "a"), into: Notes.table)
    try tx.update(tx.from(Notes.table).where(Notes.id.eq("1")), Notes.title.set("in a"))
  }
  #expect(try await first.next()??.title == "in a")
  #expect(try await count.next() == 1)
  #expect(try await a.fetch(Notes.table.first())?.notebook == "a")
  #expect(try await b.fetch(Notes.table.first())?.notebook == "b")
  #expect(try await a.fetch(Notes.table.all.limit(0).first()) == nil)
  try await a.from(Notes.table).where(Notes.title.like("in %")).update(Notes.views.add(1))
  #expect(try await b.from(Notes.table).first()?.views == 0)
  #expect(try await a.from(Notes.table).first()?.views == 1)
  await #expect(throws: MofuError.self) {
    try await a.write { tx in try tx.delete(b.from(Notes.table).where(Notes.id.eq("2"))) }
  }
  await #expect(throws: MofuError.self) {
    try await a.from(Notes.table).where(Notes.id.eq("1")).update(Notes.notebook.set("b"))
  }
  try await a.from(Notes.table).where(Notes.title.like("in %")).delete()
  #expect(try await count.next() == 0)
  #expect(try await b.fetch(Notes.table.count()) == 1)
}

private struct InvalidRead: MofuRequest {
  let sql: String
  func fetch(_ reader: MofuReader) throws -> [MofuRow] { try reader.sql(sql) }
}

@Test func requestCannotWriteOrEndTheSnapshot() async throws {
  let db = try MofuDatabase(schema: Sync.schema)
  for sql in ["COMMIT", "ATTACH ':memory:' AS other", "PRAGMA foreign_keys=OFF", "DELETE FROM notes"] {
    await #expect(throws: MofuError.self) { try await db.fetch(InvalidRead(sql: sql)) }
  }
  try await db.insert(NotesRow(id: "a", title: "ok"), into: Notes.table)
  #expect(try await db.fetch(Notes.table.count()) == 1)
}

private struct Labels: MofuRequest {
  let probe: Probe
  func fetch(_ reader: MofuReader) throws -> [String] {
    probe.increment()
    return try reader.sql("SELECT label FROM visible_labels ORDER BY label").map { try $0.decode(0) }
  }
}

@Test(.timeLimit(.minutes(1))) func viewTracksBaseTablesAndSchemaChanges() async throws {
  let db = try MofuDatabase(schema: Sync.schema)
  try await db.execute("CREATE VIEW visible_labels AS SELECT title AS label FROM notes")
  let probe = Probe()
  var live = db.watch(Labels(probe: probe)).makeAsyncIterator()
  var preferences = db.from(Preferences.table).watchCount().makeAsyncIterator()
  #expect(try await live.next() == [])
  #expect(try await preferences.next() == 0)
  try await db.insert(PreferencesRow(id: 1, value: "third"), into: Preferences.table)
  #expect(try await preferences.next() == 1)
  #expect(probe.reads == 1)
  try await db.insert(NotesRow(id: "a", title: "first"), into: Notes.table)
  #expect(try await live.next() == ["first"])
  #expect(probe.reads == 2)
  var counts = db.watch("SELECT count(*) FROM visible_labels").makeAsyncIterator()
  #expect(try await counts.next()?.first?.values == [.integer(1)])
  try await db.execute("INSERT INTO preferences(id,value) VALUES(2,'second')")
  try await db.write { tx in
    try tx.execute("DROP VIEW visible_labels")
    try tx.execute("CREATE VIEW visible_labels AS SELECT value AS label FROM preferences")
  }
  #expect(try await counts.next()?.first?.values == [.integer(2)])
  #expect(try await live.next() == ["second", "third"])
  #expect(probe.reads == 3)
  try await db.execute("UPDATE preferences SET value='fourth' WHERE id=1")
  #expect(try await live.next() == ["fourth", "second"])
}
