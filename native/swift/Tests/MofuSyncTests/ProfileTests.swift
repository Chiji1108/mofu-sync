import MofuSync
import NotesSchema
import Testing

private struct Screen: MofuRequest {
  func fetch(_ db: MofuReader) throws -> [String] {
    let notes = try db.all(Notes.table.where(Notes.title.eq("Private memo")))
    let count = try db.count(Notes.table.where(Notes.search("Private")))
    let stats = try db.fetch(Queries.NoteStats(minimum: 0, limit: 5))
    let row = try db.sql("SELECT length(?)", [.text("hidden")])
    return [String(notes.count), String(count), String(stats.count), String(row.count)]
  }
}

private struct InvalidRead: MofuRequest {
  func fetch(_ db: MofuReader) throws -> [MofuRow] { try db.sql("DELETE FROM notes") }
}

@Test func traceOnlyOneReadRequest() async throws {
  let db = try MofuDatabase(schema: Sync.schema)
  let home = try db.notebook("sensitive-id")
  try await home.insertNotes(id: "one", title: "Private memo")
  try await home.insertComments(id: "reply", note: "one", body: "Hello")
  try await db.notebook("work").insertNotes(id: "two", title: "Private memo")
  let trace = try await home.profile(Screen())
  #expect(trace.value == ["1", "1", "1", "1"])
  #expect(trace.statements.map(\.parameterCount) == [2, 2, 4, 1])
  #expect(trace.statements.map(\.rowCount) == [1, 1, 1, 1])
  #expect(trace.statements.allSatisfy { !$0.plan.isEmpty && $0.duration >= .zero })
  #expect(trace.statements[0].plan.contains { $0.detail.contains("notes_by_title") })
  #expect(!String(describing: trace.statements).contains("sensitive-id"))
  #expect(!String(describing: trace.statements).contains("Private"))
  await #expect(throws: (any Error).self) { try await db.profile(InvalidRead()) }
  let after = try await db.profile(Notes.table.count())
  #expect(after.value == 2)
  #expect(after.statements.count == 1)
}
