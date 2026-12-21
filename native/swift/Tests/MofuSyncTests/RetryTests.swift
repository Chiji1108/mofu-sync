import Foundation
import NotesSchema
import Testing

@testable import MofuSync

private let server = ProcessInfo.processInfo.environment["MOFU_RETRY_SERVER"].flatMap(URL.init(string:))

private actor Credentials {
  private(set) var requests = 0
  let token: String
  init(_ token: String) { self.token = token }
  func next() -> String {
    requests += 1
    if token == "short-delay" && requests > 1 { return "local-test" }
    if token == "lose-reply" && requests != 2 { return "local-test" }
    return token
  }
}

@Test(.enabled(if: server != nil), .timeLimit(.minutes(1)))
func retryLostReceipt() async throws {
  let db = try MofuDatabase(schema: Sync.schema, identity: "demo")
  let credentials = Credentials("lose-reply")
  let client = try MofuClient(database: db, server: server!) { await credentials.next() }
  let id = UUID().uuidString
  let home = try client.notebook(id)
  try await home.insertNotes(id: "one", title: "Offline", views: 2)
  try await home.sync()
  #expect(await credentials.requests >= 3)
  let actor = try client.actor(Sync.notebook, id)
  #expect(try await actor.pending().isEmpty)
  #expect(try await db.failures().isEmpty)
  let remote = try MofuDatabase(schema: Sync.schema, identity: "demo")
  let copy = try MofuClient(database: remote, server: server!) { "local-test" }.notebook(id)
  try await copy.sync()
  #expect(try await copy.from(Notes.table).first()?.views == 2)
}

@Test(.enabled(if: server != nil), .timeLimit(.minutes(1)))
func retryLimits() async throws {
  for (token, retries, expected, failure) in [
    ("transient", 0, 1, MofuError.http(status: 500, requestID: "0123456789abcdef-NRT", retryAfter: nil)),
    ("transient", 1, 2, .http(status: 500, requestID: "0123456789abcdef-NRT", retryAfter: nil)),
    ("wait", 2, 1, .http(status: 503, requestID: nil, retryAfter: "120")),
    ("denied", 2, 1, .notSignedIn),
  ] {
    let db = try MofuDatabase(schema: Sync.schema, identity: "demo")
    let credentials = Credentials(token)
    let client = try MofuClient(database: db, server: server!) { await credentials.next() }
    let home = try client.notebook(UUID().uuidString)
    await #expect(throws: failure) { try await home.sync(retries: retries) }
    #expect(await credentials.requests == expected)
  }
}

@Test func retryDelayFromHeader() {
  let now = Date(timeIntervalSince1970: 0)
  #expect(retryDelay(" 3 ") == 3000)
  #expect(retryDelay("Thu, 01 Jan 1970 00:00:12 GMT", now: now) == 12000)
  #expect(retryDelay("bad date") == 0)
  #expect(retryDelay("-3") == 0)
  #expect(retryDelay("999999999999999999999999") == Int(Int32.max))
}

@Test(.enabled(if: server != nil), .timeLimit(.minutes(1)))
func retryHeldActorAfterServerDelay() async throws {
  let db = try MofuDatabase(schema: Sync.schema, identity: "demo")
  let credentials = Credentials("short-delay")
  let client = try MofuClient(database: db, server: server!) { await credentials.next() }
  let home = try client.notebook(UUID().uuidString)
  let actor = try #require(home.actor)
  try await home.insertNotes(id: "one", title: "Offline")
  let started = ContinuousClock.now
  let hold = Task { try await home.hold() }
  defer { hold.cancel() }
  for _ in 0..<500 {
    if try await actor.pending().isEmpty { break }
    try await Task.sleep(for: .milliseconds(20))
  }
  #expect(try await actor.pending().isEmpty)
  #expect(started.duration(to: .now) >= .seconds(1))
}
