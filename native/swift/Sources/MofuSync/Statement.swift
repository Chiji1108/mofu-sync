import Foundation

/// A checked SQL mutation. The RETURNING rows are decoded before commit.
public protocol MofuMutation<Value>: Sendable {
  associatedtype Value: Sendable
  func execute(_ transaction: MofuTransaction) throws -> Value
}

/// A checked UPDATE or DELETE whose owner is bound by a scoped transaction.
public protocol MofuScopedMutation<Value>: Sendable {
  associatedtype Value: Sendable
  func execute(_ transaction: MofuTransaction) throws -> Value
}

extension MofuScope {
  public func execute<M: MofuScopedMutation>(_ statement: M) async throws -> M.Value {
    try await write { tx in try tx.execute(statement) }
  }
}

extension MofuDatabase {
  public func execute<M: MofuMutation>(_ statement: M) async throws -> M.Value {
    try await write { tx in try tx.execute(statement) }
  }
}

extension MofuTransaction {
  public func execute<M: MofuScopedMutation>(_ statement: M) throws -> M.Value {
    guard scope != nil else { throw MofuError.value("Run this statement inside the actor scope.") }
    return try statement.execute(self)
  }

  /// Bind the owner between the SET values and the original WHERE parameters.
  public func actorSQL(_ text: String, _ args: [SQLValue], actor: String, at index: Int) throws -> [MofuRow] {
    guard let scope, scope.kind.name == actor, (0...args.count).contains(index) else {
      throw MofuError.value("Expected a \(actor) scope for this mutation.")
    }
    var bound = args
    bound.insert(.text(scope.id), at: index)
    return try sql(text, bound)
  }

  public func execute<M: MofuMutation>(_ statement: M) throws -> M.Value {
    guard scope == nil else { throw MofuError.value("Run a whole-file statement outside the actor scope.") }
    return try statement.execute(self)
  }

  /// Used by generated mutations even when called through the protocol directly.
  public func databaseSQL(_ text: String, _ args: [SQLValue]) throws -> [MofuRow] {
    guard scope == nil else { throw MofuError.value("Run a whole-file statement outside the actor scope.") }
    return try sql(text, args)
  }
}

extension MofuReader {
  /// SQLite collects dependencies on the snapshot used by this request.
  /// The generated CTEs bind one actor id per shared table.
  public func querySQL(_ text: String, _ args: [SQLValue], actor: String?, bindings: Int, tables: [String]) throws
    -> [MofuRow]
  {
    guard scope?.kind.name == actor else { throw MofuError.value("Wrong actor scope for SQL request.") }
    dependencies.formUnion(tables)
    let owners = scope.map { Array(repeating: SQLValue.text($0.id), count: bindings) } ?? []
    return try sql(text, owners + args)
  }
}

extension SQLValue {
  /// One parameter for a checked IN list, encoded with the column's normal codec.
  public static func list<T: MofuValue>(_ input: [T]) throws -> SQLValue {
    let values: [Any] = try input.map { value in
      switch try value.sqlValue() {
      case .integer(let n): return n
      case .real(let n) where n.isFinite: return n
      case .text(let text) where !text.utf8.contains(0): return text
      default: throw MofuError.value("Expected a number or Unicode text without NUL in an IN list.")
      }
    }
    let data = try JSONSerialization.data(withJSONObject: values)
    return .text(String(decoding: data, as: UTF8.self))
  }
}
