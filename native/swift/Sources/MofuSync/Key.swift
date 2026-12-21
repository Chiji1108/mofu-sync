/// A generated primary key doubles as a one-row read request. When the
/// physical key contains the actor, only a scope supplies that component.
public struct MofuKey<Row: MofuRecord>: MofuRequest {
  let table: MofuTable<Row>
  let values: [SQLValue]
  let failure: String?

  public init(_ table: MofuTable<Row>, _ values: [any MofuValue]) {
    self.table = table
    do {
      self.values = try values.map { try $0.sqlValue() }
      failure = nil
    } catch {
      self.values = []
      failure = error.localizedDescription
    }
  }

  func checked(_ table: MofuTable<Row>) throws -> [SQLValue] {
    if let failure { throw MofuError.value(failure) }
    guard self.table == table, !values.isEmpty, !values.contains(.null),
      values.count == table.key.filter({ $0 != table.actor }).count
    else { throw MofuError.value("Expected the complete primary key of " + table.name) }
    return values
  }

  func statement(_ scope: ScopeKey?) throws -> (String, [SQLValue]) {
    let values = try checked(table)
    let columns = table.key.filter { $0 != table.actor }
    if scope == nil && columns.count != table.key.count {
      throw MofuError.value("Use the matching actor scope for a composite key.")
    }
    let clause = columns.map { quoted($0) + (table.actor == nil ? " IS ?" : " COLLATE BINARY IS ?") }.joined(separator: " AND ")
    return try table.where(MofuFilter(sql: clause, bound: values)).select(scope, first: true)
  }
  public func fetch(_ db: MofuReader) throws -> Row? {
    let (sql, args) = try statement(db.scope)
    return try db.sql(sql, args).first.map(Row.init(mofuRow:))
  }
}
