import Foundation

public enum MofuEditError: Error, Equatable, Sendable, LocalizedError {
  case missing
  case immutable(columns: [String])
  case conflict(columns: [String])

  public var errorDescription: String? {
    switch self {
    case .missing: "The row is no longer available on this device."
    case .immutable(let names): "Cannot change the row's identity: " + names.joined(separator: ", ")
    case .conflict(let names): "These fields have changed since editing began: " + names.joined(separator: ", ")
    }
  }
}

extension MofuTable {
  package func values(of row: Row) throws -> [SQLValue] {
    let values = try row.mofuValues()
    guard values.count == columns.count else { throw MofuError.schema("Regenerate this table's model.") }
    return values
  }

  /// Rebase only keystrokes made after a save started onto its returned row.
  package func rebase(from sent: Row, to edited: Row, over stored: Row) throws -> Row {
    let sent = try values(of: sent)
    let edits = try values(of: edited)
    var result = try values(of: stored)
    for i in columns.indices where sent[i] != edits[i] { result[i] = edits[i] }
    return try Row(mofuRow: MofuRow(columns: columns, values: result))
  }
}

extension MofuTransaction {
  /// Compare, patch and re-read in this write transaction. Concurrent edits
  /// already visible on the device are preserved unless both editors chose
  /// different values for the same column. A later remote operation is still
  /// governed by the schema's sync rules.
  @discardableResult
  public func saveChanges<R>(in table: MofuTable<R>, from original: R, to edited: R) throws -> R {
    try scope?.validate(table)
    let before = try table.values(of: original)
    let after = try table.values(of: edited)
    let key = table.columns.indices.filter { table.key.contains(table.columns[$0]) }
    guard !key.isEmpty, key.count == table.key.count, key.allSatisfy({ before[$0] != .null }) else {
      throw MofuError.value("Editing requires a non-null primary key.")
    }
    var identity = key
    if let actor = table.actor, let i = table.columns.firstIndex(of: actor) {
      if let scope, before[i] != .text(scope.id) { throw MofuError.value("This row belongs to another actor.") }
      if !identity.contains(i) { identity.append(i) }
    }
    let immutable = identity.filter { before[$0] != after[$0] }.map { table.columns[$0] }
    guard immutable.isEmpty else { throw MofuEditError.immutable(columns: immutable) }
    let equal = table.actor == nil ? " IS ?" : " COLLATE BINARY IS ?"
    let predicate = identity.map { quoted(table.columns[$0]) + equal }.joined(separator: " AND ")
    let args = identity.map { before[$0] }
    let source = quoted(table.name)
    func read() throws -> R {
      let sql = "SELECT " + table.fields + " FROM " + source + " WHERE " + predicate
      guard let row = try self.sql(sql, args).first else { throw MofuEditError.missing }
      return try R(mofuRow: row)
    }

    let stored = try read()
    let current = try table.values(of: stored)
    let changes = table.columns.indices.filter { before[$0] != after[$0] && after[$0] != current[$0] }
    let conflicts = changes.filter { before[$0] != current[$0] }.map { table.columns[$0] }
    guard conflicts.isEmpty else { throw MofuEditError.conflict(columns: conflicts) }
    if changes.isEmpty { return stored }
    let assignments = changes.map { quoted(table.columns[$0]) + " = ?" }.joined(separator: ", ")
    try execute(
      table.updatePrefix + source + " SET " + assignments + " WHERE " + predicate, changes.map { after[$0] } + args)
    return try read()
  }
}
