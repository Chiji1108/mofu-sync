import Foundation

/// Use a value type whose Hashable fields describe every input to the read.
/// Equal requests in the same database and actor share one observation.
public protocol MofuRequest<Value>: Hashable, Sendable {
  associatedtype Value: Equatable & Sendable
  func fetch(_ db: MofuReader) throws -> Value
}

/// A synchronous, read-only view of one SQLite snapshot. Only valid during
/// the request's fetch method. Read dependencies are collected by SQLite.
public final class MofuReader {
  private var connection: SQLite?
  private var trace: ReadTrace?
  var dependencies: Set<String> = []
  let scope: ScopeKey?

  init(_ connection: SQLite, scope: ScopeKey?) {
    self.connection = connection
    self.scope = scope
  }

  public var actorID: String? { scope?.id }

  func hasSyncStorage() throws -> Bool {
    guard let connection else { throw MofuError.value("The read transaction has ended.") }
    return connection.hasSyncStorage
  }

  /// Raw SQL is explicit and is never rewritten. Bind actorID yourself when
  /// crossing actor boundaries or querying application-specific views.
  public func sql(_ sql: String, _ values: [SQLValue] = []) throws -> [MofuRow] {
    guard let connection else { throw MofuError.value("The read transaction has ended.") }
    return try connection.run(sql, values, reading: true, trace: trace)
  }

  public func fetch<R: MofuRequest>(_ request: R) throws -> R.Value { try request.fetch(self) }

  public func all<R: MofuRecord>(_ table: MofuTable<R>) throws -> [R] {
    try table.all.fetch(self)
  }

  public func all<R: MofuRecord>(_ selection: MofuSelection<R>) throws -> [R] {
    try selection.fetch(self)
  }

  public func first<R: MofuRecord>(_ selection: MofuSelection<R>) throws -> R? {
    try selection.first().fetch(self)
  }

  public func count<R: MofuRecord>(_ selection: MofuSelection<R>) throws -> Int64 {
    try selection.count().fetch(self)
  }

  static func run<R: MofuRequest>(
    _ request: R, in db: SQLite, scope: ScopeKey?, trace: ReadTrace? = nil
  ) throws -> (R.Value, Set<String>) {
    let reader = MofuReader(db, scope: scope)
    reader.trace = trace
    defer { reader.connection = nil }
    let (value, reads) = try db.tracking { try request.fetch(reader) }
    return (value, reads.union(reader.dependencies))
  }
}

struct SQLRequest: MofuRequest {
  let sql: String
  let args: [SQLValue]
  func fetch(_ db: MofuReader) throws -> [MofuRow] { try db.sql(sql, args) }
}

extension MofuDatabase {
  public func fetch<R: MofuRequest>(_ request: R) async throws -> R.Value {
    try await store.fetch(request, scope: nil)
  }

  public func watch<R: MofuRequest>(_ request: R) -> AsyncThrowingStream<R.Value, any Error> {
    store.watch(request, scope: nil)
  }
}

extension Store {
  func fetch<R: MofuRequest>(_ request: R, scope: ScopeKey?) throws -> R.Value {
    try db.snapshot { try MofuReader.run(request, in: db, scope: scope).0 }
  }

  nonisolated func watch<R: MofuRequest>(
    _ request: R, scope: ScopeKey?
  ) -> AsyncThrowingStream<R.Value, any Error> {
    AsyncThrowingStream(bufferingPolicy: .bufferingNewest(1)) { continuation in
      let id = UUID()
      let registration = Task { await subscribe(id, continuation, request, scope: scope) }
      continuation.onTermination = { [weak self] _ in
        registration.cancel()
        Task {
          await registration.value
          await self?.unsubscribe(id)
        }
      }
    }
  }

  private func subscribe<R: MofuRequest>(
    _ id: UUID, _ listener: AsyncThrowingStream<R.Value, any Error>.Continuation, _ request: R, scope: ScopeKey?
  ) {
    guard !Task.isCancelled else { return }
    // Start tracking other connections before the first snapshot. A commit
    // racing the first read is either visible in it or wakes the monitor.
    startMonitoring()
    requests.subscribe(id, listener, request, scope: scope, db: db)
    stopMonitoringIfIdle()
  }

  private func unsubscribe(_ id: UUID) {
    requests.remove(id)
    stopMonitoringIfIdle()
  }
}

private struct RequestKey: Hashable {
  let type: ObjectIdentifier
  let value: AnyHashable
  let scope: ScopeKey?
}

private struct Revisions {
  let tables: [String: Int64]
  let schema: Int64

  init(_ db: SQLite) throws {
    let rows = try db.run("SELECT name,revision FROM mofu_versions")
    var versions: [String: Int64] = [:]
    for row in rows { versions[try String.read(row["name"])] = try Int64.read(row["revision"]) }
    tables = versions
    guard let row = try db.run("PRAGMA schema_version").first else {
      throw MofuError.value("Missing SQLite schema version.")
    }
    schema = try row.decode(0)
  }
}

private protocol Observation: AnyObject {
  var empty: Bool { get }
  func refresh(_ connection: SQLite, versions: Revisions) throws
  func fail(_ error: any Error)
  func remove(_ id: UUID)
}

private final class Observed<R: MofuRequest>: Observation {
  typealias Listener = AsyncThrowingStream<R.Value, any Error>.Continuation
  let request: R
  let scope: ScopeKey?
  var listeners: [UUID: Listener] = [:]
  private var last: R.Value?
  private var dependencies: [String: Int64]?
  private var schema: Int64?
  var empty: Bool { listeners.isEmpty }

  init(_ request: R, _ scope: ScopeKey?) {
    self.request = request
    self.scope = scope
  }

  func attach(_ id: UUID, _ listener: Listener) {
    listeners[id] = listener
    if let last { listener.yield(last) }
  }

  func refresh(_ connection: SQLite, versions: Revisions) throws {
    // COUNT(*) on a view can report only the underlying tables. A schema
    // change invalidates even a dependency set containing no view names.
    if schema == versions.schema, let dependencies,
      dependencies.allSatisfy({ versions.tables[$0.key] == $0.value })
    {
      return
    }
    let (next, tables) = try MofuReader.run(request, in: connection, scope: scope)
    let tracked = versions.tables.filter { tables.contains($0.key) }
    let missing = tables.subtracting(tracked.keys)
    schema = versions.schema
    dependencies = tracked
    if !missing.isEmpty {
      let views = try connection.run("SELECT name FROM main.sqlite_schema WHERE type='view'")
        .map { try String.read($0["name"]) }
      if tracked.isEmpty || !missing.isSubset(of: Set(views)) {
        // A table outside the schema has no Mofu revision trigger.
        dependencies = nil
      }
    }
    if let last, last == next { return }
    last = .some(next)
    for listener in listeners.values { listener.yield(next) }
  }

  func fail(_ error: any Error) {
    for listener in listeners.values { listener.finish(throwing: error) }
    listeners.removeAll()
  }
  func remove(_ id: UUID) { listeners[id] = nil }
  deinit { for listener in listeners.values { listener.finish() } }
}

/// Owned exclusively by Store, including its type-erased request keys.
/// One read transaction serves all observers woken by a commit.
final class RequestRegistry {
  private var live: [RequestKey: any Observation] = [:]
  private var keys: [UUID: RequestKey] = [:]
  var isEmpty: Bool { live.isEmpty }

  func subscribe<R: MofuRequest>(
    _ id: UUID, _ listener: AsyncThrowingStream<R.Value, any Error>.Continuation,
    _ request: R, scope: ScopeKey?, db: SQLite
  ) {
    let key = RequestKey(type: ObjectIdentifier(R.self), value: request, scope: scope)
    let group = (live[key] as? Observed<R>) ?? Observed(request, scope)
    do {
      try db.snapshot { try group.refresh(db, versions: Revisions(db)) }
      live[key] = group
      keys[id] = key
      group.attach(id, listener)
    } catch {
      listener.finish(throwing: error)
    }
  }

  func remove(_ id: UUID) {
    guard let key = keys.removeValue(forKey: id), let group = live[key] else { return }
    group.remove(id)
    if group.empty { live[key] = nil }
  }

  func refresh(_ db: SQLite) {
    guard !live.isEmpty else { return }
    do {
      try db.snapshot {
        let revisions = try Revisions(db)
        for (key, group) in live {
          do { try group.refresh(db, versions: revisions) } catch {
            group.fail(error)
            live[key] = nil
          }
        }
      }
    } catch {
      for group in live.values { group.fail(error) }
      live.removeAll()
      keys.removeAll()
    }
  }
}
