#if DEBUG && targetEnvironment(simulator)
  import AppIntents
  import Foundation
  import MofuSync
  import WidgetKit

  /// Launched by native/test/apple.ts on a dedicated simulator with a local test actor.
  func verifyWidget(using db: MofuDatabase) async throws {
    guard let server = ProcessInfo.processInfo.environment["MOFU_TEST_SERVER"].flatMap(URL.init(string:)),
      server.host == "127.0.0.1"
    else { throw CocoaError(.fileReadUnknown) }
    let before = await NoteEntry.current().timeline()
    let client = try MofuClient(database: db, server: server) { "local-test" }
    let actor = try client.actor(Sync.notebook, "home")
    _ = try await Count().perform()
    let after = await NoteEntry.current().timeline()
    guard before.entries.first?.note?.views == 0, after.entries.first?.note?.views == 1,
      after.policy == .never, NoteEntry().timeline().policy != .never,
      try await actor.pending().count == 2
    else { throw CocoaError(.fileWriteUnknown) }
    try await actor.sync()
    let peer = try MofuDatabase(schema: Sync.schema, identity: "demo")
    let other = try MofuClient(database: peer, server: server) { "local-test" }
    try await other.actor(Sync.notebook, "home").sync()
    guard try await Notebook.welcome(in: peer).first()?.views == 1 else { throw CocoaError(.fileReadCorruptFile) }
    try "OK".write(to: .documentsDirectory.appending(path: "result.txt"), atomically: true, encoding: .utf8)
  }
#endif
