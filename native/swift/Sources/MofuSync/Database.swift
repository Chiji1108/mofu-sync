import Foundation

public final class MofuDatabase: Sendable {
  let store: Store
  public let file: URL?

  /// Open the app's database and migrate it atomically. Supply the same
  /// identity every time a file belongs to a signed-in user.
  /// A file has a companion marker excluded from backups. Set recoverCopy
  /// only to resolve a confirmed marker mismatch. Queued edits become
  /// unknown outcomes instead of being sent again under a new client id.
  public init(
    schema: MofuSchema, file: URL? = nil, identity: String? = nil, markerFile: URL? = nil, recoverCopy: Bool = false
  ) throws {
    self.file = file
    store = try Store(
      file: file, schema: schema, identity: identity, shared: false, readOnly: false, markerFile: markerFile,
      recoverCopy: recoverCopy)
  }

  /// For a widget or app extension. Only opens a migrated database, never
  /// installs a schema or initiates networking. Opt in to writes for intents.
  public init(shared file: URL, schema: MofuSchema, identity: String? = nil, readOnly: Bool = true, markerFile: URL? = nil)
    throws
  {
    self.file = file
    store = try Store(
      file: file, schema: schema, identity: identity, shared: true, readOnly: readOnly, markerFile: markerFile)
  }

  public static func file(inAppGroup identifier: String, named name: String = "mofu.sqlite") throws -> URL {
    guard let folder = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: identifier) else {
      throw MofuError.unavailable("Check the App Group entitlement for \(identifier).")
    }
    return folder.appending(path: name, directoryHint: .notDirectory)
  }

  public func from<R: MofuRecord>(_ table: MofuTable<R>) -> MofuRows<R> { MofuRows(store, table) }
  public func insert<R: MofuRecord>(_ row: R, into table: MofuTable<R>) async throws {
    try await store.write { tx in try tx.insert(row, into: table) }
  }
  public func read(_ sql: String, _ args: [SQLValue] = []) async throws -> [MofuRow] { try await store.read(sql, args) }
  public func execute(_ sql: String, _ args: [SQLValue] = []) async throws {
    try await store.write { tx in try tx.execute(sql, args) }
  }
  public func write<T: Sendable>(_ body: @escaping @Sendable (MofuTransaction) throws -> T) async throws -> T {
    try await store.write(body)
  }
  public func watch(_ sql: String, _ args: [SQLValue] = []) -> AsyncThrowingStream<[MofuRow], any Error> {
    watch(SQLRequest(sql: sql, args: args))
  }

  /// One local transaction, one actor and one server decision for all its changes.
  public func atomic<T: Sendable>(
    _ actor: MofuActor, _ id: String, _ body: @escaping @Sendable (MofuTransaction) throws -> T
  ) async throws -> T {
    try requireActorID(id)
    guard store.definitions[actor.name] != nil else { throw MofuError.schema("Unknown sync actor.") }
    return try await store.write { tx in
      try tx.execute(Scripts.shared.get()["atomic"][0], [.text(actor.name + "/" + id)])
      let result = try body(tx)
      try tx.execute("DELETE FROM mofu_atomic")
      return result
    }
  }
}
