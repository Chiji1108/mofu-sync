import Foundation

public protocol MofuRecord: Sendable, Equatable {
  init(mofuRow: MofuRow) throws
  func mofuValues() throws -> [SQLValue]
}

public struct MofuTable<Row: MofuRecord>: Hashable, Sendable {
  public let name: String
  public let columns: [String]
  public let key: [String]
  public let actor: String?
  let rules: [MofuFieldRule]
  let rowID: String?
  public init(
    _ name: String, columns: [String], key: [String], actor: String? = nil,
    rowID: String? = nil, rules: [MofuFieldRule] = []
  ) {
    self.rowID = rowID
    self.rules = rules
    self.name = name
    self.columns = columns
    self.key = key
    self.actor = actor
  }
  // These expressions use the same JSON key as the capture triggers.
  // The actor can be part of a composite local primary key.
  private var metadata: String {
    guard let actor else { return "0" }
    func literal(_ value: String) -> String { "'" + value.replacingOccurrences(of: "'", with: "''") + "'" }
    func field(_ column: String) -> String { quoted(name) + "." + quoted(column) }
    let keys = key.filter { $0 != actor }.map(field).joined(separator: ",")
    return "actor = " + literal(actor + "/") + " || " + field(actor) + " AND [table] = " + literal(name)
      + " AND [key] = json_array(" + keys + ")"
  }
  /// Rows with an edit awaiting confirmation from their actor.
  public var isPending: MofuFilter<Row> {
    .init(sql: "EXISTS(SELECT 1 FROM mofu_rows WHERE " + metadata + " AND pending IS NOT NULL)", values: [])
  }
  /// Server insertion order. Unconfirmed inserts appear at the newest end.
  public func byArrival(newestFirst: Bool = false) -> MofuOrder<Row> {
    .init(
      sql: "(SELECT arrival FROM mofu_rows WHERE " + metadata + ") " + (newestFirst ? "DESC NULLS FIRST" : "ASC NULLS LAST"))
  }
  public func arrived(after version: Int64) -> MofuFilter<Row> {
    .init(sql: "(SELECT arrival FROM mofu_rows WHERE " + metadata + ") > ?", values: [version])
  }

  var fields: String { columns.map(quoted).joined(separator: ", ") }
  // An imported REPLACE policy must never silently delete another
  // actor's row on a primary key or secondary UNIQUE conflict.
  var insertInto: String { actor == nil ? "INSERT INTO " : "INSERT OR ABORT INTO " }
  var updatePrefix: String { actor == nil ? "UPDATE " : "UPDATE OR ABORT " }
  var insertSQL: String {
    insertInto + quoted(name) + " (" + fields + ") VALUES ("
      + Array(repeating: "?", count: columns.count).joined(separator: ",") + ")"
  }
}

public struct MofuColumn<Row: MofuRecord, Value: MofuValue>: Sendable {
  public let name: String
  public init(_ name: String) { self.name = name }
  /// Build an extension predicate with the values bound separately.
  public func predicate(_ sql: String, _ values: [any MofuValue]) -> MofuFilter<Row> {
    .init(sql: sql, values: values)
  }
  private func test(_ op: String, _ value: Value) -> MofuFilter<Row> {
    MofuFilter(sql: quoted(name) + " " + op + " ?", values: [value])
  }
  public func eq(_ value: Value) -> MofuFilter<Row> { test("IS", value) }
  public func ne(_ value: Value) -> MofuFilter<Row> { test("IS NOT", value) }
  public func lt(_ value: Value) -> MofuFilter<Row> { test("<", value) }
  public func lte(_ value: Value) -> MofuFilter<Row> { test("<=", value) }
  public func gt(_ value: Value) -> MofuFilter<Row> { test(">", value) }
  public func gte(_ value: Value) -> MofuFilter<Row> { test(">=", value) }
  public func like(_ value: String) -> MofuFilter<Row> where Value == String { test("LIKE", value) }
  public func set(_ value: Value) -> MofuAssignment<Row> { .init(name: name, increment: false, value: value) }
  public func add(_ amount: Value) -> MofuAssignment<Row> where Value: Numeric {
    .init(name: name, increment: true, value: amount)
  }
  public var asc: MofuOrder<Row> { .init(sql: quoted(name) + " ASC") }
  public var desc: MofuOrder<Row> { .init(sql: quoted(name) + " DESC") }
}
public struct MofuFilter<Row: MofuRecord>: Hashable, Sendable {
  let sql: String
  private let bound: [SQLValue]
  private let failure: String?

  init(sql: String, values: [any MofuValue]) {
    self.sql = sql
    do {
      bound = try values.map { try $0.sqlValue() }
      failure = nil
    } catch {
      bound = []
      failure = error.localizedDescription
    }
  }
  init(sql: String, bound: [SQLValue], failure: String? = nil) {
    self.sql = sql
    self.bound = bound
    self.failure = failure
  }
  func arguments() throws -> [SQLValue] {
    if let failure { throw MofuError.value(failure) }
    return bound
  }
  public static func && (a: Self, b: Self) -> Self {
    .init(sql: "(" + a.sql + " AND " + b.sql + ")", bound: a.bound + b.bound, failure: a.failure ?? b.failure)
  }
  public static func || (a: Self, b: Self) -> Self {
    .init(sql: "(" + a.sql + " OR " + b.sql + ")", bound: a.bound + b.bound, failure: a.failure ?? b.failure)
  }
  public static prefix func ! (a: Self) -> Self {
    .init(sql: "NOT (" + a.sql + ")", bound: a.bound, failure: a.failure)
  }
}

public struct MofuOrder<Row: MofuRecord>: Hashable, Sendable { let sql: String }
public struct MofuAssignment<Row: MofuRecord>: Sendable {
  let name: String
  let increment: Bool
  let value: any MofuValue
  private var expression: String { increment ? quoted(name) + " + ?" : "?" }
  var sql: String { quoted(name) + " = " + expression }
  var changed: String { quoted(name) + " COLLATE BINARY IS NOT (" + expression + ")" }
}

extension MofuTable {
  public var all: MofuSelection<Row> { MofuSelection(table: self) }
  public func `where`(_ condition: MofuFilter<Row>) -> MofuSelection<Row> { all.where(condition) }
  public func orderBy(_ columns: MofuOrder<Row>...) -> MofuSelection<Row> { all.ordered(columns) }
  public func first() -> MofuFirst<Row> { all.first() }
  public func count() -> MofuCount<Row> { all.count() }
}

/// An immutable query independent of any connection. Use it as a request,
/// or compose several selections inside one MofuRequest.fetch implementation.
public struct MofuSelection<Row: MofuRecord>: MofuRequest {
  let table: MofuTable<Row>
  var filter: MofuFilter<Row>?
  var order: [MofuOrder<Row>] = []
  var limit: Int?
  var offset = 0

  public func `where`(_ filter: MofuFilter<Row>) -> Self {
    var copy = self
    copy.filter = self.filter.map { $0 && filter } ?? filter
    return copy
  }
  func ordered(_ columns: [MofuOrder<Row>]) -> Self {
    var copy = self
    copy.order = columns
    return copy
  }
  public func orderBy(_ columns: MofuOrder<Row>...) -> Self { ordered(columns) }
  public func limit(_ n: Int, offset: Int = 0) -> Self {
    var copy = self
    copy.limit = n
    copy.offset = offset
    return copy
  }
  public func first() -> MofuFirst<Row> { MofuFirst(selection: self) }
  public func count() -> MofuCount<Row> { MofuCount(selection: self) }

  func predicate(_ scope: ScopeKey?) throws -> MofuFilter<Row>? {
    guard let scope else { return filter }
    try scope.validate(table)
    let match = MofuFilter<Row>(sql: quoted(scope.kind.name) + " COLLATE BINARY IS ?", bound: [.text(scope.id)])
    return filter.map { match && $0 } ?? match
  }

  func select(_ scope: ScopeKey?, first: Bool = false, joined: String? = nil, groups: [String] = []) throws -> (String, [SQLValue]) {
    let whereClause = try predicate(scope)
    var sql = joined ?? ("SELECT " + table.fields + " FROM " + quoted(table.name))
    if let whereClause { sql += " WHERE " + whereClause.sql }
    if !groups.isEmpty { sql += " GROUP BY " + groups.map(quoted).joined(separator: ",") }
    if !order.isEmpty { sql += " ORDER BY " + order.map(\.sql).joined(separator: ",") }
    if let n = first ? min(1, limit ?? 1) : limit {
      guard n >= 0, offset >= 0 else { throw MofuError.value("Negative limit or offset.") }
      sql += " LIMIT \(n) OFFSET \(offset)"
    }
    return (sql, try whereClause?.arguments() ?? [])
  }

  public func fetch(_ db: MofuReader) throws -> [Row] {
    let (sql, args) = try select(db.scope)
    return try db.sql(sql, args).map(Row.init(mofuRow:))
  }
}

public struct MofuFirst<Row: MofuRecord>: MofuRequest {
  let selection: MofuSelection<Row>
  public func fetch(_ db: MofuReader) throws -> Row? {
    let (sql, args) = try selection.select(db.scope, first: true)
    return try db.sql(sql, args).first.map(Row.init(mofuRow:))
  }
}

public struct MofuCount<Row: MofuRecord>: MofuRequest {
  let selection: MofuSelection<Row>
  public func fetch(_ db: MofuReader) throws -> Int64 {
    let (sql, args) = try selection.select(db.scope)
    return try db.sql("SELECT COUNT(*) FROM (" + sql + ")", args).first?.values.first?.int ?? 0
  }
}

public struct MofuRows<Row: MofuRecord>: Sendable {
  let store: Store
  let scope: ScopeKey?
  var selection: MofuSelection<Row>
  var table: MofuTable<Row> { selection.table }

  init(_ store: Store, _ table: MofuTable<Row>, scope: ScopeKey? = nil) {
    self.store = store
    self.scope = scope
    self.selection = table.all
  }
  private func selecting(_ selection: MofuSelection<Row>) -> Self {
    var copy = self
    copy.selection = selection
    return copy
  }
  public func `where`(_ filter: MofuFilter<Row>) -> Self { selecting(selection.where(filter)) }
  public func orderBy(_ columns: MofuOrder<Row>...) -> Self { selecting(selection.ordered(columns)) }
  public func limit(_ n: Int, offset: Int = 0) -> Self { selecting(selection.limit(n, offset: offset)) }
  public func all() async throws -> [Row] { try await store.fetch(selection, scope: scope) }
  public func first() async throws -> Row? { try await store.fetch(selection.first(), scope: scope) }
  public func count() async throws -> Int64 { try await store.fetch(selection.count(), scope: scope) }

  public func watch() -> AsyncThrowingStream<[Row], any Error> { store.watch(selection, scope: scope) }
  public func watchFirst() -> AsyncThrowingStream<Row?, any Error> { store.watch(selection.first(), scope: scope) }
  public func watchCount() -> AsyncThrowingStream<Int64, any Error> { store.watch(selection.count(), scope: scope) }

  fileprivate func modify(_ assignments: [MofuAssignment<Row>]?) throws -> (String, [SQLValue]) {
    guard selection.filter != nil, selection.limit == nil, selection.order.isEmpty else {
      throw MofuError.value("Use a filter without limit or orderBy to modify rows. Use SQL explicitly for a whole table.")
    }
    guard let predicate = try selection.predicate(scope) else { throw MofuError.value("Missing predicate.") }
    let clause = " WHERE " + predicate.sql
    let args = try predicate.arguments()
    if let assignments {
      guard !assignments.isEmpty else { throw MofuError.value("Update needs a column.") }
      if let scope, assignments.contains(where: { $0.name == scope.kind.name }) {
        throw MofuError.value("Cannot assign an actor column inside an actor scope.")
      }
      guard Set(assignments.map(\.name)).count == assignments.count else {
        throw MofuError.value("Assign a column only once.")
      }
      let values = try table.encoded(assignments)
      let sql =
        table.updatePrefix + quoted(table.name) + " SET " + assignments.map(\.sql).joined(separator: ",")
        + " WHERE (" + predicate.sql + ") AND (" + assignments.map(\.changed).joined(separator: " OR ") + ")"
      return (sql, values + args + values)
    }
    return ("DELETE FROM " + quoted(table.name) + clause, args)
  }
  public func update(_ assignments: MofuAssignment<Row>...) async throws {
    let (sql, args) = try modify(assignments)
    try await store.write { tx in try table.reportingChecks { try tx.execute(sql, args) } }
  }
  public func updateReturning(_ assignments: MofuAssignment<Row>...) async throws -> [Row] {
    let (query, args) = try modify(assignments)
    return try await store.write { tx in
      try table.reportingChecks { try tx.sql(query + " RETURNING " + table.fields, args).map(Row.init(mofuRow:)) }
    }
  }
  public func deleteReturning() async throws -> [Row] {
    let (query, args) = try modify(nil)
    return try await store.write { tx in
      try tx.sql(query + " RETURNING " + table.fields, args).map(Row.init(mofuRow:))
    }
  }
  public func delete() async throws {
    let (sql, args) = try modify(nil)
    try await store.write { tx in try tx.execute(sql, args) }
  }
}

func observe<T: Sendable & Equatable>(store: Store, read: @Sendable @escaping () async throws -> T) -> AsyncThrowingStream<
  T, any Error
> {
  AsyncThrowingStream(bufferingPolicy: .bufferingNewest(1)) { continuation in
    let task = Task {
      var previous: T?
      do {
        for await _ in await store.changes() {
          let current = try await read()
          if current != previous {
            previous = current
            continuation.yield(current)
          }
        }
        continuation.finish()
      } catch { continuation.finish(throwing: error) }
    }
    continuation.onTermination = { _ in task.cancel() }
  }
}

/// Valid only during the synchronous body of a write. There is no await
/// point while the database holds its write lock.
public final class MofuTransaction {
  private var connection: SQLite?
  private let owner: Store
  var scope: ScopeKey?
  init(_ db: SQLite, owner: Store) {
    connection = db
    self.owner = owner
  }

  public func from<R>(_ table: MofuTable<R>) -> MofuRows<R> {
    MofuRows(owner, table, scope: scope)
  }
  func validated<R>(_ query: MofuRows<R>) throws -> MofuRows<R> {
    guard query.store === owner, scope == nil || scope == query.scope else {
      throw MofuError.value("A transaction cannot use a query from a different database or scope.")
    }
    return query
  }
  public func actorID(_ kind: MofuActor) throws -> String {
    guard let scope, scope.kind == kind else { throw MofuError.value("Use the matching actor scope.") }
    return scope.id
  }
  func invalidate() { connection = nil }
  public func sql(_ sql: String, _ args: [SQLValue] = []) throws -> [MofuRow] {
    guard let connection, connection.inTransaction else { throw MofuError.value("Transaction has ended.") }
    return try connection.run(sql, args)
  }
  public func execute(_ sql: String, _ args: [SQLValue] = []) throws {
    _ = try self.sql(sql, args)
  }
  public func insert<R: MofuRecord>(_ record: R, into table: MofuTable<R>) throws {
    var values = try record.mofuValues()
    if let scope {
      try scope.validate(table)
      guard let i = table.columns.firstIndex(of: scope.kind.name), values.indices.contains(i) else {
        throw MofuError.schema("Missing actor column.")
      }
      if values[i] != .null && values[i].string?.utf8.elementsEqual(scope.id.utf8) != true {
        throw MofuError.value("Cannot insert into a different actor.")
      }
      values[i] = .text(scope.id)
    }
    try table.validateRow(values)
    try execute(table.insertSQL, values)
  }
  public func all<R: MofuRecord>(_ query: MofuRows<R>) throws -> [R] {
    let (sql, args) = try validated(query).selection.select(query.scope)
    return try self.sql(sql, args).map(R.init(mofuRow:))
  }
  public func update<R: MofuRecord>(_ query: MofuRows<R>, _ assignments: MofuAssignment<R>...) throws {
    let (sql, args) = try validated(query).modify(assignments)
    try query.table.reportingChecks { try execute(sql, args) }
  }
  public func updateReturning<R>(_ query: MofuRows<R>, _ assignments: MofuAssignment<R>...) throws -> [R] {
    let (text, args) = try validated(query).modify(assignments)
    return try query.table.reportingChecks { try sql(text + " RETURNING " + query.table.fields, args).map(R.init(mofuRow:)) }
  }
  public func deleteReturning<R>(_ query: MofuRows<R>) throws -> [R] {
    let (text, args) = try validated(query).modify(nil)
    return try sql(text + " RETURNING " + query.table.fields, args).map(R.init(mofuRow:))
  }
  public func delete<R: MofuRecord>(_ query: MofuRows<R>) throws {
    let (sql, args) = try validated(query).modify(nil)
    try execute(sql, args)
  }
}

extension MofuFilter {
  /// Called by a generated table with a local FTS5 index.
  public static func search(_ term: String, matching sql: String, short: String? = nil, columns: Int = 1) -> Self {
    guard !term.isEmpty && !term.utf8.contains(0) else { return .init(sql: "0", bound: []) }
    if let short, term.unicodeScalars.prefix(3).count < 3 {
      return .init(sql: short, bound: Array(repeating: .text(term), count: columns))
    }
    let phrase = "\"" + term.replacingOccurrences(of: "\"", with: "\"\"") + (short == nil ? "\"*" : "\"")
    return .init(sql: sql, bound: [.text(phrase)])
  }
}
