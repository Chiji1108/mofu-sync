import Foundation
import MofuSync
import NotesSchema
import Testing

@Test func applicationSQLKeepsTransactionBoundaries() async throws {
  let db = try MofuDatabase(schema: Sync.schema)
  let insert = "INSERT INTO notes(id,title,notebook) VALUES ('a','raw; value','home')"
  for sql in ["/* early */ END", "COMMIT", "ROLLBACK", "ATTACH ':memory:' AS other", "SAVEPOINT a", "PRAGMA query_only=OFF"]
  {
    await #expect(throws: MofuError.self) { _ = try await db.read(sql) }
    await #expect(throws: MofuError.self) {
      try await db.atomic(Sync.notebook, "home") { tx in
        try tx.execute(insert)
        try tx.execute(sql)
      }
    }
    #expect(try await db.from(Notes.table).count() == 0)
    #expect(try await db.read("SELECT * FROM mofu_outbox").isEmpty)
  }
  await #expect(throws: MofuError.self) {
    try await db.write { tx in
      try tx.execute(insert)
      #expect(throws: MofuError.self) {
        try tx.execute(insert.replacingOccurrences(of: "INSERT", with: "INSERT OR ROLLBACK"))
      }
      try tx.execute(insert)
    }
  }
  #expect(try await db.from(Notes.table).count() == 0)
  #expect(try await db.read("PRAGMA table_info(notes)").count == 10)
  try await db.execute(insert)
  #expect(try await db.from(Notes.table).count() == 1)
}

@Test func queriesAndRollback() async throws {
  let db = try MofuDatabase(schema: Sync.schema)
  let inbox = db.from(Notes.table).where(Notes.starred.eq(true) && Notes.rating.ne(nil))
  let live = inbox.orderBy(Notes.title.desc).watch()
  var iterator = live.makeAsyncIterator()
  #expect(try await iterator.next() == [])
  try await db.write { tx in
    try tx.insert(
      NotesRow(id: "a", title: "it's ? 😺", starred: true, preview: Data([0, 255]), rating: 2.5), into: Notes.table)
    try tx.insert(
      NotesRow(
        id: "b", title: "two", starred: true, tags: ["one", 1], attributes: ["ok": true, "other": nil], preview: Data(),
        rating: 1.5), into: Notes.table)
    #expect(try tx.all(inbox).count == 2)
  }
  let rows = try await iterator.next()
  #expect(rows?.map(\.id) == ["b", "a"])
  #expect(rows?[0].attributes == ["ok": true, "other": nil])
  #expect(rows?[0].preview == Data())
  #expect(rows?[1].preview == Data([0, 255]))
  #expect(try await db.read("SELECT * FROM mofu_outbox").isEmpty)
  try await inbox.update(Notes.notebook.set("one"), Notes.views.add(1))
  #expect(try await inbox.count() == 2)
  #expect(try await db.read("SELECT * FROM mofu_outbox").count == 2)
  await #expect(throws: MofuError.self) {
    try await db.atomic(Sync.notebook, "one") { tx in
      try tx.delete(inbox)
      try tx.insert(NotesRow(id: "c", title: "rollback", notebook: "two"), into: Notes.table)
    }
  }
  #expect(try await inbox.count() == 2)
  #expect(try await db.read("SELECT * FROM mofu_outbox").count == 2)
}

@Test(.timeLimit(.minutes(1))) func widget() async throws {
  let dir = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
  try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
  defer { try? FileManager.default.removeItem(at: dir) }
  let file = dir.appending(path: "notes.sqlite")
  #expect(throws: MofuError.self) { try MofuDatabase(shared: file, schema: Sync.schema) }
  let db = try MofuDatabase(schema: Sync.schema, file: file, identity: "demo")
  #expect(throws: MofuError.differentAccount) { try MofuDatabase(schema: Sync.schema, file: file, identity: "other") }
  try await db.insert(NotesRow(id: "a", title: "one", notebook: "one"), into: Notes.table)
  let reader = try MofuDatabase(shared: file, schema: Sync.schema, identity: "demo")
  let widget = try MofuDatabase(shared: file, schema: Sync.schema, identity: "demo", readOnly: false)
  #expect(try await reader.from(Notes.table).first()?.title == "one")
  await #expect(throws: MofuError.readOnly) { try await reader.execute("DELETE FROM notes") }
  var watch = db.from(Notes.table).watch().makeAsyncIterator()
  #expect(try await watch.next()?.first?.views == 0)
  try await widget.from(Notes.table).where(Notes.id.eq("a")).update(Notes.views.add(2))
  #expect(try await watch.next()?.first?.views == 2)
  #if os(macOS)
    let process = Process()
    process.executableURL = URL(fileURLWithPath: "/usr/bin/sqlite3")
    process.arguments = [file.path, "UPDATE notes SET title='from another process'"]
    try process.run()
    process.waitUntilExit()
    #expect(process.terminationStatus == 0)
    #expect(try await watch.next()?.first?.title == "from another process")
    #expect(try await reader.read("SELECT * FROM mofu_outbox").count == 3)
  #endif
  let reopened = try MofuDatabase(schema: Sync.schema, file: file, identity: "demo")
  #expect(try await reopened.from(Notes.table).first()?.views == 2)
}

@Test func credentialsRequireHTTPSOutsideLoopback() throws {
  let db = try MofuDatabase(schema: Sync.schema)
  for url in ["http://service.test", "https://user@service.test", "https://app.test/sync?who", "https://app.test/#who"] {
    #expect(throws: MofuError.self) {
      _ = try MofuClient(database: db, server: URL(string: url)!) { "unused" }
    }
  }
}
