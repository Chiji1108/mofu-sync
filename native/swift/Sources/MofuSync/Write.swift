import Foundation

/// A typed write with explicit presence. Generated input factories set
/// required fields. An omitted field keeps its previous value on conflict.
public struct MofuInput<Row: MofuRecord>: Sendable {
  let table: MofuTable<Row>
  private var fields: [String: any MofuValue] = [:]

  public init(_ table: MofuTable<Row>) { self.table = table }

  public func set<T>(_ column: MofuColumn<Row, T>, _ value: T) -> Self {
    var copy = self
    // updateValue keeps Optional.none boxed as a value. Dictionary's
    // subscript setter could instead remove the entry.
    copy.fields.updateValue(value, forKey: column.name)
    return copy
  }

  /// Check a form before saving it. An actor scope supplies the actor at write time.
  public func validate() throws {
    _ = try encoded(in: nil, implicitActor: true)
  }

  func encoded(in scope: ScopeKey?, implicitActor: Bool = false) throws -> [String: SQLValue] {
    var values: [String: SQLValue] = [:]
    for (name, value) in fields { values[name] = try table.encode(value, field: name) }
    guard values.keys.allSatisfy(table.columns.contains) else { throw MofuError.schema("Unknown input column.") }
    if let scope {
      try scope.validate(table)
      let column = scope.kind.name
      if let value = values[column], value != .null && value != .text(scope.id) {
        throw MofuError.value("Cannot insert into a different actor.")
      }
      values[column] = .text(scope.id)
    }
    try table.validateFields(values, inserting: true, implicitActor: implicitActor)
    return values
  }
}

/// Both the local database and an actor scope can run the same edits.
public protocol MofuWriter: Sendable {
  func fetch<R: MofuRequest>(_ request: R) async throws -> R.Value
  func write<T: Sendable>(_ body: @escaping @Sendable (MofuTransaction) throws -> T) async throws -> T
}
extension MofuDatabase: MofuWriter {}
extension MofuScope: MofuWriter {}

extension MofuWriter {
  public func find<R>(_ key: MofuKey<R>) async throws -> R? { try await fetch(key) }

  @discardableResult
  public func insert<R>(_ input: MofuInput<R>) async throws -> R {
    try await write { tx in try tx.insert(input) }
  }
  @discardableResult
  public func upsert<R>(_ input: MofuInput<R>) async throws -> R {
    try await write { tx in try tx.upsert(input) }
  }
  @discardableResult
  public func insertMany<R>(_ inputs: [MofuInput<R>]) async throws -> [R] {
    try await write { tx in try tx.insertMany(inputs) }
  }
  @discardableResult
  public func upsertMany<R>(_ inputs: [MofuInput<R>]) async throws -> [R] {
    try await write { tx in try tx.upsertMany(inputs) }
  }
}

extension MofuReader {
  public func find<R>(_ key: MofuKey<R>) throws -> R? { try fetch(key) }
}

extension MofuTransaction {
  public func find<R>(_ key: MofuKey<R>) throws -> R? {
    let (text, args) = try key.statement(scope)
    return try sql(text, args).first.map(R.init(mofuRow:))
  }

  @discardableResult
  public func insert<R>(_ input: MofuInput<R>) throws -> R { try save(input, upsert: false) }
  @discardableResult
  public func upsert<R>(_ input: MofuInput<R>) throws -> R { try save(input, upsert: true) }
  @discardableResult
  public func insertMany<R>(_ inputs: [MofuInput<R>]) throws -> [R] { try inputs.map { try insert($0) } }
  @discardableResult
  public func upsertMany<R>(_ inputs: [MofuInput<R>]) throws -> [R] { try inputs.map { try upsert($0) } }

  private func save<R>(_ input: MofuInput<R>, upsert: Bool) throws -> R {
    let table = input.table
    let values = try input.encoded(in: scope)
    let names = table.columns.filter { values[$0] != nil }
    let columns = names.map(quoted).joined(separator: ",")
    let placeholders = Array(repeating: "?", count: names.count).joined(separator: ",")
    let target = quoted(table.name)
    var text = table.insertInto + target
    text += names.isEmpty ? " DEFAULT VALUES" : " (" + columns + ") VALUES (" + placeholders + ")"
    let merge = upsert && (table.rowID.map { values[$0] != nil } ?? true)
    if merge {
      guard !table.key.isEmpty, table.key.allSatisfy({ values[$0] != nil && values[$0] != .null }) else {
        throw MofuError.value("Upsert requires the complete primary key of " + table.name)
      }
      text += " ON CONFLICT (" + table.key.map(quoted).joined(separator: ",") + ") DO "
      let mutable = names.filter { $0 != table.actor && !table.key.contains($0) }.map(quoted)
      if mutable.isEmpty {
        text += "NOTHING"
      } else {
        text += "UPDATE SET " + mutable.map { $0 + "=excluded." + $0 }.joined(separator: ",") + " WHERE "
        if let owner = table.actor {
          let identity = table.key.contains(owner) ? table.key : table.key + [owner]
          for column in identity.map(quoted) { text += column + " COLLATE BINARY IS excluded." + column + " AND " }
        }
        text += "(" + mutable.map { $0 + " COLLATE BINARY IS NOT excluded." + $0 }.joined(separator: " OR ") + ")"
      }
    }
    if let row = try sql(text + " RETURNING " + table.fields, names.compactMap { values[$0] }).first {
      return try R(mofuRow: row)
    }
    guard merge else { throw MofuError.value("Insert returned no row.") }
    // Equal input emits no update. Read it under the same write lock and
    // require the same owner even for a key which is globally unique.
    var keys = table.key
    if let actor = table.actor, !keys.contains(actor) { keys.append(actor) }
    let predicate = keys.map { quoted($0) + (table.actor == nil ? "" : " COLLATE BINARY") + " IS ?" }.joined(separator: " AND ")
    let lookup = "SELECT " + table.fields + " FROM " + target + " WHERE " + predicate
    guard let row = try sql(lookup, keys.map { values[$0] ?? .null }).first else {
      throw MofuError.value("The primary key belongs to a different actor or differs under BINARY comparison.")
    }
    return try R(mofuRow: row)
  }
}
