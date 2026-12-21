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
