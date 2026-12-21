/// An unavailable row can be on an unloaded page, hidden, or deleted.
/// Keep its identity until a change to the source actually removes the link.
public enum MofuRelated<Target: MofuRecord, ID: MofuValue & Hashable>: Equatable, Sendable {
  case none
  case unavailable(ID)
  case loaded(Target)
}

public struct MofuJoined<Row: MofuRecord, Target: MofuRecord, ID: MofuValue & Hashable>: Equatable, Sendable {
  public let row: Row
  public let related: MofuRelated<Target, ID>
}

/// Generated for each reference in your schema. Its query matches both the
/// referenced key and the actor and never hides a row with a missing target.
public struct MofuReference<Row: MofuRecord, Target: MofuRecord, ID: MofuValue & Hashable>: Hashable, Sendable {
  let sql: String
  let column: Int
  let key: Int
  let source: MofuTable<Row>
  let target: MofuTable<Target>

  public init(_ sql: String, column: Int, key: Int, source: MofuTable<Row>, target: MofuTable<Target>) {
    self.sql = sql
    self.column = column
    self.key = key
    self.source = source
    self.target = target
  }

  func read(_ input: MofuRow, width: Int) throws -> MofuJoined<Row, Target, ID> {
    let row = try Row(mofuRow: input)
    guard let id: ID = try input.decode(column) else { return .init(row: row, related: .none) }
    guard target.columns.indices.contains(key), input.values.count == width + target.columns.count else {
      throw MofuError.schema("Reference and target have different columns. Regenerate your SDK.")
    }
    guard input.values[width + key] != .null else { return .init(row: row, related: .unavailable(id)) }
    let value = MofuRow(columns: target.columns, values: Array(input.values.dropFirst(width)))
    return .init(row: row, related: .loaded(try Target(mofuRow: value)))
  }
}

extension MofuSelection {
  public func include<Target, ID>(_ reference: MofuReference<Row, Target, ID>) -> MofuJoin<Row, Target, ID> {
    MofuJoin(selection: self, reference: reference)
  }
}

public struct MofuJoin<Row: MofuRecord, Target: MofuRecord, ID: MofuValue & Hashable>: MofuRequest {
  let selection: MofuSelection<Row>
  let reference: MofuReference<Row, Target, ID>

  public func fetch(_ db: MofuReader) throws -> [MofuJoined<Row, Target, ID>] {
    let (sql, values) = try selection.select(db.scope, joined: reference.sql)
    return try db.sql(sql, values).map { try reference.read($0, width: selection.table.columns.count) }
  }
  public func first() -> MofuJoinedFirst<Row, Target, ID> { .init(join: self) }
}

public struct MofuJoinedFirst<Row: MofuRecord, Target: MofuRecord, ID: MofuValue & Hashable>: MofuRequest {
  let join: MofuJoin<Row, Target, ID>
  public func fetch(_ db: MofuReader) throws -> MofuJoined<Row, Target, ID>? {
    let (sql, args) = try join.selection.select(db.scope, first: true, joined: join.reference.sql)
    return try db.sql(sql, args).first.map { try join.reference.read($0, width: join.selection.table.columns.count) }
  }
}

extension MofuRows {
  public func include<Target, ID>(_ reference: MofuReference<Row, Target, ID>) -> MofuJoinedRows<Row, Target, ID> {
    .init(store: store, scope: scope, join: selection.include(reference))
  }
}

public struct MofuJoinedRows<Row: MofuRecord, Target: MofuRecord, ID: MofuValue & Hashable>: Sendable {
  let store: Store
  let scope: ScopeKey?
  let join: MofuJoin<Row, Target, ID>

  public func all() async throws -> [MofuJoined<Row, Target, ID>] { try await store.fetch(join, scope: scope) }
  public func first() async throws -> MofuJoined<Row, Target, ID>? { try await store.fetch(join.first(), scope: scope) }
  public func watch() -> AsyncThrowingStream<[MofuJoined<Row, Target, ID>], any Error> { store.watch(join, scope: scope) }
  public func watchFirst() -> AsyncThrowingStream<MofuJoined<Row, Target, ID>?, any Error> {
    store.watch(join.first(), scope: scope)
  }
}

extension MofuScope {
  /// Request each missing target at most once in this call. Observe the
  /// original join for changes. The actor may have no row for a given key.
  @discardableResult
  public func loadMissing<R, T, ID>(
    _ link: MofuReference<R, T, ID>, in rows: [MofuJoined<R, T, ID>]
  ) async throws -> Int {
    try key.validate(link.source)
    try key.validate(link.target)
    guard let index = link.source.columns.firstIndex(of: kind.name) else {
      throw MofuError.schema("Missing actor column.")
    }
    // SQLite compares text keys byte for byte, including normalization forms.
    var seen = Set<SQLValue>()
    var keys: [MofuKey<T>] = []
    for item in rows {
      guard case .unavailable(let missing) = item.related else { continue }
      let fields = try item.row.mofuValues()
      guard fields.indices.contains(index), case .text(let owner) = fields[index], owner.utf8.elementsEqual(id.utf8) else {
        throw MofuError.value("The reference belongs to another actor.")
      }
      if try seen.insert(missing.sqlValue()).inserted { keys.append(MofuKey(link.target, [missing])) }
    }
    if !keys.isEmpty { try await loadRows(link.target, keys: keys) }
    return keys.count
  }
}
