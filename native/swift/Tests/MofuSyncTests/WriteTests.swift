import Foundation
import MofuSync
import NotesSchema
import Testing

@Test func scopedInputsPreserveOmittedFieldsAndReturnChangedRows() async throws {
  let db = try MofuDatabase(schema: Sync.schema)
  let home = try db.notebook("home")
  let away = try db.notebook("away")
  let one = Notes.key(id: "one")
  let original = try await home.insert(
    Notes.input(id: "one", title: "Coffee").set(Notes.draft, "mine")
      .set(Notes.views, 3).set(Notes.preview, Data([0, 255])))
  #expect(original.notebook == "home" && original.views == 3)
  #expect(try await db.find(one) == original)
  #expect(try await away.find(one) == nil)
  var updates = home.watch(one).makeAsyncIterator()
  #expect(try await updates.next() == original)
  let saved = try await home.upsert(Notes.input(id: "one", title: "Tea"))
  #expect(try await updates.next() == saved)
  #expect(saved.draft == "mine" && saved.views == 3 && saved.preview == Data([0, 255]))
  let again = try await home.upsert(Notes.input(id: "one", title: "Tea"))
  #expect(again == saved)
  let rows = home.from(Notes.table).where(Notes.id.eq("one"))
  #expect(try await rows.updateReturning(Notes.title.set("Tea")).isEmpty)
  let times = try await rows.updateReturning(Notes.views.add(2))
  #expect(times.count == 1 && times.first?.views == 5)
  let cleared = try await home.upsert(Notes.input(id: "one", title: "Tea").set(Notes.draft, nil))
  #expect(cleared.views == 5 && cleared.draft == nil)
  await #expect(throws: (any Error).self) {
    try await away.upsert(Notes.input(id: "one", title: "Unsafe"))
  }
  #expect(try await home.find(one) == cleared)
  #expect(try await rows.deleteReturning() == [cleared])
  #expect(try await home.find(one) == nil)
  let local = try await db.upsert(Preferences.input(value: "dark"))
  #expect(try await db.find(Preferences.key(id: 1)) == local)
}

@Test func writeManyRollsBackAndKeepsInputOrder() async throws {
  let db = try MofuDatabase(schema: Sync.schema)
  let home = try db.notebook("home")
  let coffee = Notes.input(id: "z", title: "Coffee")
  let tea = Notes.input(id: "a", title: "Tea").set(Notes.draft, "private")
  await #expect(throws: (any Error).self) {
    try await home.insertMany([coffee, tea, coffee])
  }
  #expect(try await home.from(Notes.table).count() == 0)
  #expect(try await db.read("SELECT 1 FROM mofu_outbox").isEmpty)
  let inserted = try await home.insertMany([coffee, tea])
  #expect(inserted.map(\.id) == ["z", "a"])
  let titles = try await home.atomic { tx in
    let rows = try tx.upsertMany([tea, coffee, Notes.input(id: "a", title: "Chai")])
    #expect(try tx.find(Notes.key(id: "a"))?.draft == "private")
    return rows.map(\.title)
  }
  #expect(titles == ["Tea", "Coffee", "Chai"])
  #expect(try await db.read("SELECT 1 FROM mofu_outbox").count == 3)
}

@Test func formChecksMatchLocalWritesAndCountUnicodeScalars() async throws {
  let first = Preferences.input(value: String(repeating: "🍵", count: 50))
  let tooLong = Preferences.input(value: String(repeating: "🍵", count: 49) + "e\u{301}")
  try first.validate()
  do {
    try tooLong.validate()
    Issue.record("Expected maxLength")
  } catch let bad as MofuValidationError {
    #expect(bad.issues.map(\.code) == ["maxLength"])
    #expect(bad.issues.first?.table == "preferences")
    #expect(bad.issues.first?.field == "value")
    #expect(bad.issues.first?.limit == 50)
  }
  #expect(throws: MofuValidationError.self) { try Preferences.table.validate(Preferences.value.set("")) }
  #expect(throws: MofuValidationError.self) { try Preferences.input(value: "\0").validate() }
  #expect(throws: MofuValidationError.self) { try MofuInput(Preferences.table).validate() }
  try Notes.input(id: "one", title: "Tea").set(Notes.rating, nil).validate()
  #expect(throws: MofuValidationError.self) { try Notes.table.validate(NotesRow(id: "x", title: "Tea", rating: .nan)) }
  let db = try MofuDatabase(schema: Sync.schema)
  await #expect(throws: MofuValidationError.self) { try await db.upsertMany([first, tooLong]) }
  #expect(try await db.from(Preferences.table).count() == 0)
  let home = try db.notebook("home")
  let row = try await home.insert(Notes.input(id: "one", title: "Tea").set(Notes.rating, 5))
  await #expect(throws: MofuValidationError.self) {
    try await home.from(Notes.table).where(Notes.id.eq("one")).update(Notes.rating.set(5.01))
  }
  #expect(try await home.find(Notes.key(id: "one")) == row)
  await #expect(throws: MofuValidationError.self) {
    try await home.insert(NotesRow(id: "two", title: "Coffee", rating: -1), into: Notes.table)
  }
}

@Test func localRowIDs() async throws {
  let db = try MofuDatabase(schema: Sync.schema)
  let first = try await db.insert(Preferences.input(value: "light"))
  let saved = try await db.upsertMany([
    Preferences.input(value: "new"),
    Preferences.input(value: "dark").set(Preferences.id, first.id),
    Preferences.input(value: "zero").set(Preferences.id, 0),
  ])
  #expect(saved.map(\.id) == [2, 1, 0])
  #expect(try await db.find(Preferences.key(id: first.id))?.value == "dark")
}
