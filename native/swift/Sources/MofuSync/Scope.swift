import Foundation

func requireActorID(_ id: String) throws {
  guard !id.isEmpty, id != ".", id != "..", !id.utf8.contains(0) else {
    throw MofuError.value("Invalid sync actor id.")
  }
}

struct ScopeKey: Hashable, Sendable {
  let kind: MofuActor
  let id: String

  func validate<R>(_ table: MofuTable<R>) throws {
    guard table.actor == kind.name else {
      throw MofuError.schema("Table \(table.name) is outside the \(kind.name) scope.")
    }
  }

  static func == (a: Self, b: Self) -> Bool {
    a.kind == b.kind && a.id.utf8.elementsEqual(b.id.utf8)
  }

  func hash(into hasher: inout Hasher) {
    hasher.combine(kind)
    hasher.combine(Data(id.utf8))
  }
}

/// A view of one actor's rows. Use a generated accessor on MofuDatabase
/// for offline work, or on MofuClient to include a sync handle.
public struct MofuScope: Sendable {
  public let database: MofuDatabase
  public let actor: SyncedActor?
  let key: ScopeKey
  public var id: String { key.id }
  public var kind: MofuActor { key.kind }

  init(_ database: MofuDatabase, kind: MofuActor, id: String, actor: SyncedActor?) throws {
    try requireActorID(id)
    guard database.store.definitions[kind.name] != nil else {
      throw MofuError.schema("Unknown sync actor.")
    }
    self.database = database
    self.actor = actor
    self.key = ScopeKey(kind: kind, id: id)
  }

  public func from<R>(_ table: MofuTable<R>) -> MofuRows<R> {
    MofuRows(database.store, table, scope: key)
  }
  public func insert<R>(_ row: R, into table: MofuTable<R>) async throws {
    try await write { tx in try tx.insert(row, into: table) }
  }
  public func fetch<R: MofuRequest>(_ request: R) async throws -> R.Value {
    try await database.store.fetch(request, scope: key)
  }
  public func watch<R: MofuRequest>(_ request: R) -> AsyncThrowingStream<R.Value, any Error> {
    database.store.watch(request, scope: key)
  }
  public func write<T: Sendable>(_ body: @escaping @Sendable (MofuTransaction) throws -> T) async throws -> T {
    try await database.write { tx in
      tx.scope = key
      return try body(tx)
    }
  }
  public func atomic<T: Sendable>(_ body: @escaping @Sendable (MofuTransaction) throws -> T) async throws -> T {
    try await database.atomic(kind, id) { tx in
      tx.scope = key
      return try body(tx)
    }
  }
  func connected() throws -> SyncedActor {
    guard let actor else { throw MofuError.unavailable("Create this scope from a MofuClient to synchronize it.") }
    return actor
  }
  public func sync(retries: Int = 1) async throws { try await connected().sync(retries: retries) }
  #if os(watchOS)
    public func hold(pollEvery: Duration = .seconds(30)) async throws {
      try await connected().hold(pollEvery: pollEvery)
    }
  #else
    public func hold(pollEvery: Duration = .seconds(30), realtime: Bool = false) async throws {
      try await connected().hold(pollEvery: pollEvery, realtime: realtime)
    }
  #endif
  public func partition<R>(_ table: MofuTable<R>, _ value: SQLValue = .null) throws -> Partition {
    try connected().partition(table, value)
  }
  public func loadRows<R>(_ table: MofuTable<R>, keys: [MofuKey<R>]) async throws {
    try await connected().loadRows(table, keys: keys)
  }
}

extension MofuDatabase {
  public func scope(_ kind: MofuActor, _ id: String) throws -> MofuScope {
    try MofuScope(self, kind: kind, id: id, actor: nil)
  }
}

extension MofuClient {
  public func scope(_ kind: MofuActor, _ id: String) throws -> MofuScope {
    try MofuScope(db, kind: kind, id: id, actor: actor(kind, id))
  }
}

extension MofuScope: Hashable {
  public static func == (a: Self, b: Self) -> Bool {
    a.key == b.key && a.database === b.database && a.actor === b.actor
  }
  public func hash(into hasher: inout Hasher) {
    hasher.combine(key)
    hasher.combine(ObjectIdentifier(database))
    hasher.combine(actor.map(ObjectIdentifier.init))
  }
}
