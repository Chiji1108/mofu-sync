import Foundation
import MofuSync
import NotesSchema
import Testing

private let serverURL = ProcessInfo.processInfo.environment["MOFU_TEST_SERVER"].flatMap(URL.init(string:))

@Test(.enabled(if: serverURL != nil), .timeLimit(.minutes(1)))
func notebookWalkthrough() async throws {
  let server = try #require(serverURL)
  let name = UUID().uuidString
  let file: URL? = nil
  let token: TokenProvider = { ProcessInfo.processInfo.environment["MOFU_TEST_TOKEN"] ?? "local-test" }

  if let room = ProcessInfo.processInfo.environment["MOFU_ADOPT_ROOM"] {
    let path = try #require(ProcessInfo.processInfo.environment["MOFU_ADOPT_DB"])
    if let baseline = ProcessInfo.processInfo.environment["MOFU_ADOPT_LOCAL"] {
      let url = URL(fileURLWithPath: path)
      let local = MofuSchema(try String(contentsOfFile: baseline, encoding: .utf8))
      let existing = try MofuDatabase(schema: local, file: url)
      #expect(try await existing.fetch(MofuDeliveryRequest()) == .empty)
      #expect(try await existing.failures().isEmpty)
      let widget = try MofuDatabase(shared: url, schema: local)
      #expect(try await widget.read("SELECT title FROM notes").count == 2)
      try await existing.execute("UPDATE notes SET title = title")
      return
    }
    let existing = try MofuDatabase(schema: Sync.schema, file: URL(fileURLWithPath: path), identity: "demo")
    let shared = try MofuClient(database: existing, server: server, token: token).notebook(room)
    #expect(try await existing.from(Notes.table).count() == 2)
    #expect(try await shared.from(Notes.table).count() == 0)
    try await existing.execute(
      "UPDATE notes SET notebook = ? WHERE id = ? AND notebook IS NULL", [.text(room), .text("chosen")])
    try await shared.sync()
  }

  let db = try MofuDatabase(schema: Sync.schema, file: file, identity: "demo")
  let client = try MofuClient(database: db, server: server, token: token)
  let home = try client.notebook(name)
  let query = home.from(Notes.table).orderBy(Notes.title.asc)
  var updates = query.watch().makeAsyncIterator()
  #expect(try await updates.next() == [])

  try await home.insertNotes(id: "first", title: "Coffee")
  try await home.from(Notes.table).where(Notes.id.eq("first")).update(Notes.views.add(1))
  #expect(try await query.first()?.views == 1)
  try await home.sync()

  let reader = try MofuDatabase(schema: Sync.schema, identity: "demo")
  let other = try MofuClient(database: reader, server: server, token: token).notebook(name)
  try await other.sync()
  #expect(try await other.from(Notes.table).first()?.views == 1)
}

@Test(.timeLimit(.minutes(1)))
func watchLocalNotebook() async throws {
  let db = try MofuDatabase(schema: Sync.schema)
  let home = try db.notebook("home")
  let query = home.from(Notes.table)
  var updates = query.watch().makeAsyncIterator()
  #expect(try await updates.next() == [])

  try await home.insertNotes(id: "a", title: "Coffee")
  let rows = try await updates.next()
  #expect(rows?.first?.title == "Coffee")
}

@Test func localNotebook() async throws {
  let db = try MofuDatabase(schema: Sync.schema)
  let home = try db.notebook("home")
  try await home.insertMany([
    Notes.input(id: "a", title: "Coffee").set(Notes.draft, "Buy filters"),
    Notes.input(id: "b", title: "Tea"),
  ])
  let saved = try await home.upsert(Notes.input(id: "a", title: "Espresso"))
  #expect(saved.draft == "Buy filters")
  let changed = try await home.from(Notes.table).where(Notes.id.eq("a")).updateReturning(Notes.views.add(1))
  #expect(changed.first?.views == 1)
  let note = try await home.find(Notes.key(id: "a"))
  #expect(note?.title == "Espresso")
}

@Test func validateNote() throws {
  let input = Notes.input(id: "a", title: "Tea").set(Notes.rating, 6)
  do {
    try input.validate()
    Issue.record("Expected a rating error")
  } catch let problem as MofuValidationError {
    #expect(problem.issues.first?.field == "rating")
    #expect(problem.issues.first?.code == "maximum")
  }
}

@Test(.timeLimit(.minutes(1))) func checkedSQL() async throws {
  let db = try MofuDatabase(schema: Sync.schema)
  let home = try db.notebook("home")
  let away = try db.notebook("away")
  _ = try await home.insert(Notes.input(id: "tea", title: "Tea"))
  _ = try await away.insert(Comments.input(id: "outside", note: "tea", body: "Private"))

  let request = Queries.NoteStats(minimum: 0, limit: 5)
  var updates = home.watch(request).makeAsyncIterator()
  #expect(try await updates.next()?.isEmpty == true)
  _ = try await home.insert(Comments.input(id: "one", note: "tea", body: "Hello"))
  #expect(try await updates.next()?.first?.replies == 1)
  let stats = try await home.fetch(request)
  #expect(stats.first?.title == "Tea")

  let thread = try await home.from(Notes.table).includeMany(Comments.noteRelation).first()
  #expect(thread?.children.map(\.id) == ["one"])
  let outside = try await away.from(Comments.table).include(Comments.noteRelation).first()
  #expect(outside?.related == .unavailable("tea"))

  #expect(try await home.fetch(Queries.ByTitle(term: nil)).count == 1)
  #expect(try await home.fetch(Queries.ByTitle(term: "Coffee")).isEmpty)
  #expect(Queries.ByTitle(term: "é") != Queries.ByTitle(term: "e\u{301}"))
  let selected = Queries.PickedNotes(ids: ["tea", "cake"], minimum: 0, maximum: 5)
  #expect(try await home.fetch(selected).map(\.title) == ["Tea"])
  #expect(try await home.fetch(Queries.PickedNotes(ids: [], minimum: 0, maximum: 5)).isEmpty)

  let buckets = try await home.fetch(Queries.ViewBuckets(through: 2))
  #expect(buckets.map(\.total) == [1, 0, 0])
  await #expect(throws: MofuError.self) { try await db.fetch(request) }
  await #expect(throws: MofuError.self) { try await home.fetch(Queries.Settings()) }
  _ = try await db.execute(Queries.SavePreference(id: 1, value: "light"))
  let saved = try await db.execute(Queries.SavePreference(id: 1, value: "dark"))
  #expect(saved.first?.value == "dark")
  #expect(try await db.fetch(Queries.Settings()).first?.value == "dark")
  try await db.execute(Queries.RemovePreference(id: 1))
  #expect(try await db.fetch(Queries.Settings()).isEmpty)

  let other = try db.notebook("HOME")
  _ = try await other.insert(Notes.input(id: "milk", title: "Milk"))
  _ = try await db.insert(Notes.input(id: "draft", title: "Private"))
  let ids = ["milk", "draft", "tea"]
  let mark = Queries.MarkNotes(starred: true, ids: ids)
  await #expect(throws: MofuError.self) { try await db.write { tx in try mark.execute(tx) } }
  let marked = try await home.execute(mark)
  #expect(marked.map(\.id) == ["tea"])
  #expect(marked.first?.starred == true)
  try await home.execute(Queries.DeleteNotes(ids: ids))
  #expect(try await home.find(Notes.key(id: "tea")) == nil)
  #expect(try await other.find(Notes.key(id: "milk"))?.starred == false)
  #expect(try await db.find(Notes.key(id: "draft"))?.starred == false)
}

@Test(.timeLimit(.minutes(1))) func projectNotes() async throws {
  let db = try MofuDatabase(schema: Sync.schema)
  let home = try db.notebook("home")
  let grouped = home.from(Notes.table)
    .select(Notes.starred, Notes.views.sum(), Notes.rating.avg())
    .groupBy(Notes.starred)
    .orderBy(Notes.views.sum().desc)
  var updates = grouped.watch().makeAsyncIterator()
  #expect(try await updates.next()?.isEmpty == true)
  let empty = try await home.from(Notes.table).select(countRows(), Notes.views.sum(), Notes.rating.max()).first()
  #expect(empty?.first == 0 && empty?.second == nil && empty?.third == nil)
  _ = try await home.insertMany([
    Notes.input(id: "a", title: "Tea").set(Notes.views, 3).set(Notes.starred, true).set(Notes.rating, 2),
    Notes.input(id: "b", title: "Milk").set(Notes.views, 1),
    Notes.input(id: "c", title: "Tea").set(Notes.views, 5).set(Notes.starred, true).set(Notes.rating, 4),
  ])
  let rows = try await updates.next()
  #expect(rows?.first?.first == true && rows?.first?.second == 8 && rows?.first?.third == 3)
  #expect(rows?.last?.second == 1 && rows?.last?.third == nil)
  let titles = try await home.from(Notes.table).orderBy(Notes.title.asc).select(Notes.title).limit(2).all()
  #expect(titles == ["Milk", "Tea"])
  let request = Notes.table.all.select(Notes.title.countDistinct(), Notes.rating.count(), Notes.title.min())
  let summary = try await home.fetch(request.first())
  #expect(summary?.first == 2 && summary?.second == 2 && summary?.third == "Milk")
  let ambiguous = home.from(Notes.table).select(Notes.title, Notes.views.sum())
  await #expect(throws: MofuError.self) { try await ambiguous.all() }
}

@Test(.timeLimit(.minutes(1))) func binaryTextInGeneratedRows() async throws {
  let composed = "é"
  let decomposed = "e\u{301}"
  let before = NotesRow(id: "one", title: composed)
  let after = NotesRow(id: "one", title: decomposed)
  try #require(before != after)

  let db = try MofuDatabase(schema: Sync.schema)
  let home = try db.notebook("home")
  try await home.insertNotes(id: "one", title: composed)
  let request = Queries.PickedNotes(ids: ["one"], minimum: 0, maximum: 5)
  var updates = home.watch(request).makeAsyncIterator()
  let first = try #require(try await updates.next()?.first)
  try await home.from(Notes.table).where(Notes.id.eq("one")).update(Notes.title.set(decomposed))
  let next = try #require(try await home.fetch(request).first)
  try #require(first != next)
  let changed = try #require(try await updates.next()?.first)
  #expect(changed.title.utf8.elementsEqual(decomposed.utf8))
}
