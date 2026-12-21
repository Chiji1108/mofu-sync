import Foundation
import MofuSync
import NotesSchema
import Testing

// Keep an identity provider suspended even when its caller is cancelled.
// The test releases it explicitly, or on timeout to surface regressions.
private actor LoginGate {
  private(set) var calls = 0
  private var blocked: [CheckedContinuation<Void, Never>] = []
  private(set) var opened = false

  func read() async -> String {
    calls += 1
    if !opened { await withCheckedContinuation { blocked.append($0) } }
    return "local-login"
  }

  func release() {
    opened = true
    for waiter in blocked { waiter.resume() }
    blocked.removeAll()
  }

  func waitForCall() async throws {
    for _ in 0..<500 {
      if calls > 0 { return }
      try await Task.sleep(for: .milliseconds(10))
    }
    throw MofuError.value("Login never requested.")
  }

  nonisolated func safetyRelease() -> Task<Void, Error> {
    Task {
      try await Task.sleep(for: .seconds(5))
      await release()
    }
  }
}

private let server = ProcessInfo.processInfo.environment["MOFU_TEST_SERVER"].flatMap(URL.init(string:))

@Test(.enabled(if: server?.host == "127.0.0.1"), .timeLimit(.minutes(1)))
func cancellingOneActorLeavesSharedRenewalAvailable() async throws {
  let endpoint = try #require(server).deletingLastPathComponent().appendingPathComponent("credential")
  let login = LoginGate()
  let safety = login.safetyRelease()
  defer { safety.cancel() }
  let auth = try SyncToken(endpoint: endpoint, identity: "demo") { await login.read() }
  let staying = Task { try await auth.value() }
  try await login.waitForCall()
  let leaving = Task { try await auth.value() }
  try await Task.sleep(for: .milliseconds(40))
  leaving.cancel()
  await #expect(throws: CancellationError.self) { try await leaving.value }
  #expect(await !login.opened)
  await login.release()
  let token = try await staying.value
  #expect(token != nil)
  #expect(try await auth.value() == token)
  #expect(await login.calls == 1)
}

@Test(.timeLimit(.minutes(1)))
func invalidationStopsWaitersEvenIfTheProviderIsBlocked() async throws {
  let endpoint = try #require(URL(string: "https://example.invalid/token"))
  let login = LoginGate()
  let safety = login.safetyRelease()
  defer { safety.cancel() }
  let auth = try SyncToken(endpoint: endpoint, identity: "demo") { await login.read() }
  let reading = Task { try await auth.value() }
  try await login.waitForCall()
  await auth.invalidate()
  #expect(try await reading.value == nil)
  #expect(await !login.opened)
  await login.release()
}

@Test(.enabled(if: server?.host == "127.0.0.1"), .timeLimit(.minutes(1)))
func cancellingAQueuedVisitDoesNotReleaseTheActiveVisit() async throws {
  let login = LoginGate()
  let safety = login.safetyRelease()
  defer { safety.cancel() }
  let db = try MofuDatabase(schema: Sync.schema, identity: "demo")
  let client = try MofuClient(database: db, server: #require(server)) {
    _ = await login.read()
    return "local-test"
  }
  let home = try client.notebook(UUID().uuidString)
  let active = Task { try await home.sync() }
  try await login.waitForCall()
  let leaving = Task { try await home.sync() }
  let next = Task { try await home.sync() }
  try await Task.sleep(for: .milliseconds(40))
  leaving.cancel()
  await #expect(throws: CancellationError.self) { try await leaving.value }
  #expect(await !login.opened)
  #expect(await login.calls == 1)
  await login.release()
  try await active.value
  try await next.value
  #expect(await login.calls == 2)
}
