import Foundation
import MofuSync
import NotesSchema
import SQLite3
import Testing

private let base = ProcessInfo.processInfo.environment["MOFU_TEST_SERVER"].flatMap(URL.init(string:))
private func device(
  _ space: String, file: URL? = nil, token: String = ProcessInfo.processInfo.environment["MOFU_TEST_TOKEN"] ?? "local-test"
) throws -> (MofuDatabase, SyncedActor) {
  let db = try MofuDatabase(schema: Sync.schema, file: file, identity: "demo")
  let client = try MofuClient(database: db, server: base!) { token }
  return (db, try client.actor(Sync.notebook, space))
}

@Test(.enabled(if: base != nil), .timeLimit(.minutes(1)))
func localConstraintStopsSyncUntilRepaired() async throws {
  let space = UUID().uuidString
  let (a, sender) = try device(space)
  let (b, receiver) = try device(space)
  try await a.insert(NotesRow(id: "remote", title: "Tea", notebook: space), into: Notes.table)
  try await sender.sync()
  try await b.execute("CREATE UNIQUE INDEX one_title ON notes(title)")
  try await b.execute("INSERT INTO notes(id,title,draft) VALUES('local','Tea','private')")
  await #expect(throws: MofuError.localConflict) { try await receiver.hold(pollEvery: .seconds(300)) }
  #expect(await receiver.status == .stopped(.localConflict))
  #expect(try await b.from(Notes.table).count() == 1)
  #expect(try await b.from(Notes.table).first()?.draft == "private")
  try await b.execute("UPDATE notes SET title='Coffee' WHERE id='local'")
  try await receiver.sync()
  #expect(try await b.from(Notes.table).count() == 2)
  #expect(await receiver.status == .synced)
}

@Test(.enabled(if: base != nil), .timeLimit(.minutes(1)))
func httpOnly() async throws {
  let space = "team/東京 " + UUID().uuidString
  let (a, first) = try device(space)
  let (b, second) = try device(space)
  try await a.insert(
    NotesRow(
      id: "key", title: "coffee", views: 1, tags: ["tea", 3], attributes: ["a": false], preview: Data([0, 255]),
      draft: "private", notebook: space), into: Notes.table)
  #expect(try await first.pending().count == 1)
  try await first.sync()
  #expect(try await first.pending().count == 0)
  try await second.sync()
  let row = try #require(try await b.from(Notes.table).first())
  #expect(row.title == "coffee")
  #expect(row.draft == nil)
  #expect(row.preview == Data([0, 255]))
  try await a.from(Notes.table).where(Notes.id.eq("key")).update(
    Notes.views.add(4), Notes.tags.set(["tea", "green"]), Notes.attributes.set(["b": true]))
  try await b.from(Notes.table).where(Notes.id.eq("key")).update(
    Notes.views.add(2), Notes.preview.set(nil), Notes.attributes.set(["a": false, "c": nil]))
  try await second.sync()
  try await first.sync()
  try await second.sync()
  let result = try #require(try await b.from(Notes.table).first())
  #expect(result.attributes == ["c": nil, "b": true])
  #expect(result.tags == ["tea", "green"])
  #expect(result.views == 7)
  #expect(result.preview == nil)
  #expect(try await a.from(Notes.table).first()?.draft == "private")
  try await a.atomic(Sync.notebook, space) { tx in
    try tx.update(a.from(Notes.table).where(Notes.id.eq("key")), Notes.title.set(""))
    try tx.insert(NotesRow(id: "also", title: "rolled back", notebook: space), into: Notes.table)
  }
  try await first.sync()
  #expect(try await a.from(Notes.table).count() == 1)
  #expect(try await a.from(Notes.table).first()?.title == "coffee")
  let failures = try await a.failures()
  #expect(failures.count == 2)
  #expect(failures.allSatisfy { $0.failure == .rejected })
  try await first.removeFromDevice()
  #expect(try await a.from(Notes.table).count() == 0)
  try await first.sync()
  #expect(try await a.from(Notes.table).count() == 1)
}

@Test(.enabled(if: base != nil), .timeLimit(.minutes(1)))
func restoredReplica() async throws {
  let dir = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
  try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
  defer { try? FileManager.default.removeItem(at: dir) }
  let file = dir.appending(path: "source.db")
  let snapshot = dir.appending(path: "snapshot.db")
  let stale = dir.appending(path: "stale.db")
  let space = UUID().uuidString
  let (original, first) = try device(space, file: file)
  try await original.notebook(space).insertNotes(id: "n", title: "Read once", views: 1)
  try await first.sync()
  try await original.from(Notes.table).where(Notes.id.eq("n")).update(Notes.views.add(4), Notes.draft.set("private"))

  // A real SQLite backup includes pending writes still in the WAL.
  do {
    var source: OpaquePointer?
    var dest: OpaquePointer?
    defer {
      sqlite3_close(dest)
      sqlite3_close(source)
    }
    try #require(sqlite3_open_v2(file.path, &source, SQLITE_OPEN_READONLY, nil) == SQLITE_OK)
    try #require(sqlite3_open(snapshot.path, &dest) == SQLITE_OK)
    let backup = try #require(sqlite3_backup_init(dest, "main", source, "main"))
    let step = sqlite3_backup_step(backup, -1)
    let finish = sqlite3_backup_finish(backup)
    try #require(step == SQLITE_DONE && finish == SQLITE_OK)
  }
  try FileManager.default.copyItem(at: snapshot, to: stale)
  try FileManager.default.copyItem(
    at: file.appendingPathExtension("mofu-replica"), to: stale.appendingPathExtension("mofu-replica"))
  try await first.sync()

  for (url, matchingMarker) in [(snapshot, false), (stale, true)] {
    if !matchingMarker {
      #expect(throws: MofuError.replicaChanged) { try device(space, file: url) }
      _ = try MofuDatabase(schema: Sync.schema, file: url, identity: "demo", recoverCopy: true)
    }
    let (copy, replica) = try device(space, file: url)
    if matchingMarker {
      // With the marker copied too, only the server can notice a later batch.
      await #expect(throws: MofuError.outOfStep) { try await replica.sync() }
    }
    #expect(try await copy.failures().map(\.failure) == [.unknown])
    #expect(try await replica.pending().count == 0)
    #expect(try await copy.from(Notes.table).first()?.views == 1)
    try await replica.sync()
    let row = try #require(try await copy.from(Notes.table).first())
    #expect(row.views == 5)
    #expect(row.draft == "private")
  }
  let (peer, reader) = try device(space)
  try await reader.sync()
  #expect(try await peer.from(Notes.table).first()?.views == 5)
}

@Test(.enabled(if: base != nil), .timeLimit(.minutes(1)))
func widgetReopensOfflineQueue() async throws {
  let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
  try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
  defer { try? FileManager.default.removeItem(at: folder) }
  let file = folder.appending(path: "widget.sqlite")
  let space = UUID().uuidString
  do {
    let (_, replica) = try device(space, file: file, token: "invalid")
    let widget = try MofuDatabase(shared: file, schema: Sync.schema, identity: "demo", readOnly: false)
    try await widget.insert(NotesRow(id: "a", title: "from widget", notebook: space), into: Notes.table)
    await #expect(throws: MofuError.notSignedIn) { try await replica.sync() }
    await #expect(throws: MofuError.pending(writes: 1, uploads: 0)) { try await replica.removeFromDevice() }
  }
  let (_, first) = try device(space, file: file)
  try await first.sync()
  let (db, second) = try device(space)
  try await second.sync()
  #expect(try await db.from(Notes.table).first()?.title == "from widget")
}

@Test(.enabled(if: base != nil), .timeLimit(.minutes(1)))
func partitions() async throws {
  let space = UUID().uuidString
  let (a, first) = try device(space)
  let (b, second) = try device(space)
  try await a.write { tx in
    for i in 0..<54 {
      try tx.insert(CommentsRow(id: String(i), note: "topic", body: "body \(i)", notebook: space), into: Comments.table)
    }
    try tx.insert(ReactionsRow(comment: "0", author: "alice", emoji: "a", notebook: space), into: Reactions.table)
  }
  try await first.sync()
  try await second.sync()
  #expect(try await b.from(Comments.table).count() == 0)
  let thread = try second.partition(Comments.table, "topic")
  let own = try b.notebook(space)
  let request = Comments.table.all.page(size: 50, partition: "topic")
  var pages = own.watch(request).makeAsyncIterator()
  #expect(try await pages.next()?.coverage == .notLoaded)
  try await thread.loadNewest()
  let newest = try #require(try await pages.next())
  #expect(newest.coverage == .partial)
  #expect(!newest.hasMoreLocal)
  #expect(newest.rows.first?.id == "53")
  #expect(try await own.fetch(Comments.table.all.page(size: 10, partition: "topic")).hasMoreLocal)
  #expect(try await own.fetch(Comments.table.all.page(size: 10, partition: "different")).rows.isEmpty)
  #expect(try await b.from(Comments.table).count() == 50)
  try await second.loadRows(Comments.table, keys: [Comments.key(id: "0"), Comments.key(id: "none")])
  #expect(try await b.from(Reactions.table).count() == 1)
  try await thread.loadOlder()
  #expect(try await b.from(Comments.table).count() == 54)
  #expect(try await thread.ranges().count == 1)
  let all = try await own.fetch(request)
  #expect(all.coverage == .complete)
  #expect(all.hasMoreLocal)
  #expect(all.rows.count == 50)
  try await a.insert(CommentsRow(id: "new", note: "topic", body: "later", notebook: space), into: Comments.table)
  try await first.sync()
  try await second.sync()
  #expect(try await b.from(Comments.table).count() == 55)
  try await own.insertComments(id: "unsent", note: "topic", body: "offline")
  #expect(try await own.fetch(request).rows.first?.id == "unsent")
}

#if !os(watchOS)
  @Test(.enabled(if: base != nil), .timeLimit(.minutes(1)))
  func realtime() async throws {
    let space = UUID().uuidString
    let (a, first) = try device(space)
    let (b, second) = try device(space)
    let hold = Task { try await first.hold(pollEvery: .seconds(300), realtime: true) }
    defer { hold.cancel() }
    for i in 1...2 {
      try await b.insert(NotesRow(id: String(i), title: "new", notebook: space), into: Notes.table)
      try await second.sync()
      for _ in 0..<120 {
        if try await a.from(Notes.table).count() == i { break }
        try await Task.sleep(for: .milliseconds(50))
      }
      try #require(try await a.from(Notes.table).count() == i)
    }
    try await a.from(Notes.table).where(Notes.id.eq("1")).update(Notes.views.add(1))
    for _ in 0..<100 {
      if try await first.pending().count == 0 { break }
      try await Task.sleep(for: .milliseconds(50))
    }
    #expect(try await first.pending().count == 0)
    hold.cancel()
    _ = await hold.result
  }
#endif

private actor SessionReader {
  private(set) var reads = 0
  func read() -> String {
    reads += 1
    return "local-login"
  }
}

@Test(.enabled(if: base?.host == "127.0.0.1"), .timeLimit(.minutes(1)))
func sessionRenewal() async throws {
  let endpoint = base!.deletingLastPathComponent().appendingPathComponent("credential")
  let server = base!.deletingLastPathComponent().appendingPathComponent("protected")
  let session = SessionReader()
  let auth = try SyncToken(endpoint: endpoint, identity: "demo") { await session.read() }
  let db = try MofuDatabase(schema: Sync.schema, identity: "demo")
  let client = try MofuClient(database: db, server: server, token: auth.provider)
  let a = try client.actor(Sync.notebook, UUID().uuidString)
  let b = try client.actor(Sync.notebook, UUID().uuidString)
  async let first: Void = a.sync()
  async let second: Void = b.sync()
  _ = try await (first, second)
  #expect(await session.reads == 1)
  try await Task.sleep(for: .seconds(4))
  try await a.sync()
  #expect(await session.reads == 2)
  await auth.invalidate()
  try await b.sync()
  #expect(await session.reads == 3)
  let wrong = try SyncToken(endpoint: endpoint, identity: "other") { "local-login" }
  #expect(try await wrong.value() == nil)
  let revoked = try SyncToken(endpoint: endpoint, identity: "demo") { "ended" }
  #expect(try await revoked.value() == nil)
}

@Test(.enabled(if: base != nil), .timeLimit(.minutes(1)))
func recordDeliveryAndResolution() async throws {
  let space = UUID().uuidString
  let (db, actor) = try device(space)
  let own = try db.notebook(space)
  let request = Notes.table.status(Notes.key(id: "one"))
  var states = own.watch(request).makeAsyncIterator()
  #expect(try await states.next() == .empty)
  try await own.insert(NotesRow(id: "one", title: ""), into: Notes.table)
  #expect(try await states.next()?.pending == 1)
  try await actor.sync()
  let issue = try #require(try await states.next()?.failures.first)
  #expect(issue.failure == .rejected)
  #expect(issue.reason == "Give this note a title")
  #expect(try await own.fetch(Notes.table.status(Notes.key(id: "two"))) == .empty)
  await #expect(throws: MofuError.self) { try await db.notebook("elsewhere").resolve(issue) }
  await #expect(throws: MofuError.self) {
    try await own.resolve(issue) { _ in throw MofuError.value("cancel") }
  }
  #expect(try await own.fetch(request).failures == [issue])
  let corrected = try await own.resolve(issue) { tx in
    try tx.insert(NotesRow(id: "one", title: "Corrected"), into: Notes.table)
  }
  #expect(corrected)
  #expect(try await !own.resolve(issue) { _ in throw MofuError.value("duplicate") })
  let retry = try #require(try await states.next())
  #expect(retry.failures.isEmpty)
  #expect(retry.pending == 1)
  try await actor.sync()
  #expect(try await states.next()?.isConfirmed == true)
  #expect(try await own.from(Notes.table).first()?.title == "Corrected")
}

@Test(.enabled(if: base != nil), .timeLimit(.minutes(1)))
func rejectedUploadIsLocalAndRecoverable() async throws {
  let space = UUID().uuidString
  let (db, actor) = try device(space)
  let scope = try db.notebook(space)
  await #expect(throws: MofuError.readOnly) {
    try await scope.write { tx in
      _ = try tx.createAttachment(Data([1]))
      throw MofuError.readOnly
    }
  }
  #expect(try await scope.uploads().isEmpty)
  var events = scope.watchUploads().makeAsyncIterator()
  #expect(try await events.next()?.isEmpty == true)
  let file = try await scope.write { try $0.createAttachment(Data([0, 255, 3])) }
  #expect(try await events.next()?.first?.sent == 0)
  #expect(try await scope.fetch(MofuDeliveryRequest()).uploads == 1)
  await #expect(throws: MofuAttachmentError.exceedsLimit) {
    try await scope.localAttachment(file, maxBytes: 2)
  }
  await #expect(throws: MofuError.pending(writes: 0, uploads: 1)) { try await actor.removeFromDevice() }
  // This actor intentionally has no attachment bucket.
  try await actor.waitForPendingWrites()
  #expect(try await events.next()?.first?.rejected == .tooLarge)
  let summary = try await db.fetch(MofuDeliveryRequest())
  #expect(summary.uploads == 0 && summary.rejectedUploads == 1 && !summary.needsSync)
  #expect(try await scope.localAttachment(file) == Data([0, 255, 3]))
  #expect(try await scope.evictAttachment(file))
  #expect(try await events.next()?.isEmpty == true)
  try await actor.removeFromDevice()
  #expect(try await db.read("SELECT * FROM mofu_file_chunks").isEmpty)
}

private actor IntermittentProvider {
  private(set) var calls = 0
  func read() throws -> String {
    calls += 1
    if calls == 1 { throw URLError(.notConnectedToInternet) }
    return ProcessInfo.processInfo.environment["MOFU_TEST_TOKEN"] ?? "local-test"
  }
}

@Test(.enabled(if: base != nil), .timeLimit(.minutes(1)))
func sharedPageRecoversAfterOfflineOpen() async throws {
  let room = UUID().uuidString
  let (sender, remote) = try device(room)
  try await sender.notebook(room).insertComments(id: "message", note: "thread", body: "offline")
  try await remote.sync()
  let credentials = IntermittentProvider()
  let db = try MofuDatabase(schema: Sync.schema, identity: "demo")
  let client = try MofuClient(database: db, server: #require(base)) { try await credentials.read() }
  let home = try client.notebook(room)
  let thread = try home.partition(Comments.table, "thread")
  let one = Task { try await thread.hold(pollEvery: .seconds(300)) }
  defer { one.cancel() }
  for _ in 0..<500 {
    if try await home.from(Comments.table).first()?.id == "message" { break }
    try await Task.sleep(for: .milliseconds(20))
  }
  #expect(try await home.from(Comments.table).first()?.id == "message")
  let before = await credentials.calls
  #expect(before >= 3)
  let two = Task { try await thread.hold(pollEvery: .seconds(300)) }
  defer { two.cancel() }
  try await Task.sleep(for: .milliseconds(200))
  #expect(await credentials.calls == before)

  one.cancel()
  _ = await one.result
  try await home.insertNotes(id: "a", title: "still live")
  let actor = try #require(home.actor)
  for _ in 0..<500 {
    if try await actor.pending().isEmpty { break }
    try await Task.sleep(for: .milliseconds(20))
  }
  #expect(try await actor.pending().isEmpty)
  two.cancel()
  _ = await two.result
  try await remote.sync()
  #expect(try await sender.from(Notes.table).first()?.title == "still live")
  try await Task.sleep(for: .milliseconds(100))
  let stopped = await credentials.calls
  try await home.insertNotes(id: "b", title: "queue for later")
  try await Task.sleep(for: .milliseconds(200))
  #expect(await credentials.calls == stopped)
  #expect(try await actor.pending().count == 1)
}

private actor ExpiredOnce {
  var first = true
  func credential() -> String? {
    defer { first = false }
    return first ? nil : ProcessInfo.processInfo.environment["MOFU_TEST_TOKEN"] ?? "local-test"
  }
}

@Test(.enabled(if: base != nil), .timeLimit(.minutes(1)))
func flushWithoutOpeningScreens() async throws {
  let db = try MofuDatabase(schema: Sync.schema, identity: "demo")
  let request = MofuDeliveryRequest()
  var changes = db.watch(request).makeAsyncIterator()
  #expect(try await changes.next() == .empty)
  let a = try db.notebook("a/東京/" + UUID().uuidString)
  let b = try db.notebook("b/" + UUID().uuidString)
  try await a.insertNotes(id: "a", title: "Share")
  #expect(try await changes.next()?.writes == 1)
  try await b.insertNotes(id: "b", title: "")
  let whole = try #require(try await changes.next())
  #expect(whole.writes == 2)
  #expect(whole.actors.map(\.id) == [a.id, b.id])
  #expect(try await a.fetch(request).writes == 1)
  let credential = ExpiredOnce()
  let client = try MofuClient(database: db, server: #require(base)) { await credential.credential() }
  let results = try await client.syncPending()
  #expect(results.count == 2)
  #expect(results.first?.error as? MofuError == .notSignedIn)
  #expect(results.last?.error == nil)
  #expect(try await a.fetch(request).needsSync)
  #expect(try await b.fetch(request).failures == 1)
  #expect(try await client.syncPending().map(\.actor.id) == [a.id])
  #expect(try await client.syncPending().isEmpty)
  let final = try await db.fetch(request)
  #expect(!final.needsSync && final.actors.map(\.id) == [b.id] && final.failures == 1)
}

@Test func pagesUseExactPartitionIDsOnLegacyColumns() async throws {
  let db = try MofuDatabase(schema: Sync.schema)
  try await db.execute("CREATE TEMP TABLE comments(id TEXT, note TEXT COLLATE NOCASE, body TEXT, notebook TEXT)")
  try await db.execute("INSERT INTO comments VALUES('1','Room','Upper','home'),('2','room','Lower','home')")
  let home = try db.notebook("home")
  let page = try await home.fetch(Comments.table.all.page(size: 1, partition: "room"))
  #expect(page.rows.first?.body == "Lower")
  #expect(!page.hasMoreLocal)
}

@Test func scopedWritesCannotReplaceAnotherNotebook() async throws {
  let db = try MofuDatabase(schema: Sync.schema)
  try await db.execute(
    """
    CREATE TEMP TABLE comments(
      id TEXT COLLATE NOCASE, note TEXT, body TEXT UNIQUE ON CONFLICT REPLACE, notebook TEXT COLLATE NOCASE,
      PRIMARY KEY(id COLLATE BINARY) ON CONFLICT REPLACE)
    """)
  let home = try db.notebook("home")
  let other = try db.notebook("HOME")
  try await other.insertComments(id: "A", note: "n", body: "keep")
  let original = try await home.insert(Comments.input(id: "a", note: "n", body: "first"))
  await #expect(throws: MofuError.self) { try await home.insertComments(id: "A", note: "n", body: "taken") }
  await #expect(throws: MofuError.self) { try await home.upsert(Comments.input(id: "b", note: "n", body: "keep")) }
  await #expect(throws: MofuError.self) {
    try await home.from(Comments.table).where(Comments.id.eq("a")).update(Comments.body.set("keep"))
  }
  let saved = try await home.write { tx in
    var edit = original
    edit.body = "last"
    return try tx.saveChanges(in: Comments.table, from: original, to: edit)
  }
  #expect(saved.body == "last")
  #expect(try await other.from(Comments.table).first()?.body == "keep")
}
