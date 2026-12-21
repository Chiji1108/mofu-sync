import Foundation
import SQLite3

public struct MofuRow: Sendable, Equatable {
  public let columns: [String]
  public let values: [SQLValue]
  public subscript(_ column: String) -> SQLValue {
    guard let i = columns.firstIndex(of: column) else { return .null }
    return values[i]
  }
  public func decode<V: MofuValue>(_ i: Int) throws -> V {
    guard values.indices.contains(i) else { throw MofuError.value("Missing result column \(i).") }
    return try V.read(values[i])
  }
}

func quoted(_ name: String) -> String { "\"" + name.replacingOccurrences(of: "\"", with: "\"\"") + "\"" }

// SQLite invokes this authorizer synchronously during statement preparation
// (and re-preparation). Keep the tracker alive until the callback is cleared.
private final class TablesRead {
  var names: Set<String> = []
}

// sqlite3_stmt_readonly is true for COMMIT and ATTACH. Keep the transaction
// and connection under the SDK's control while running application SQL.
private func applicationSQL(
  _ context: UnsafeMutableRawPointer?, _ action: Int32,
  _ first: UnsafePointer<CChar>?, _ second: UnsafePointer<CChar>?,
  _ schema: UnsafePointer<CChar>?, _ origin: UnsafePointer<CChar>?
) -> Int32 {
  switch action {
  case SQLITE_TRANSACTION, SQLITE_SAVEPOINT, SQLITE_ATTACH, SQLITE_DETACH:
    return SQLITE_DENY
  case SQLITE_PRAGMA where second != nil:
    guard let first else { return SQLITE_DENY }
    switch String(cString: first).lowercased() {
    case "table_info", "table_xinfo", "index_list", "index_info", "index_xinfo", "foreign_key_list":
      return SQLITE_OK
    default: return SQLITE_DENY
    }
  default: return SQLITE_OK
  }
}

private func recordReads(
  _ context: UnsafeMutableRawPointer?, _ action: Int32,
  _ first: UnsafePointer<CChar>?, _ second: UnsafePointer<CChar>?,
  _ schema: UnsafePointer<CChar>?, _ origin: UnsafePointer<CChar>?
) -> Int32 {
  switch action {
  case SQLITE_READ:
    guard let first, let context else { return SQLITE_DENY }
    let tables = Unmanaged<TablesRead>.fromOpaque(context).takeUnretainedValue()
    tables.names.insert(String(cString: first))
    return SQLITE_OK
  // FTS5 checks this read-only pragma when it opens a virtual table.
  case SQLITE_PRAGMA where second == nil && first.map({ String(cString: $0) }) == "data_version":
    return SQLITE_OK
  case SQLITE_SELECT, SQLITE_FUNCTION, SQLITE_RECURSIVE:
    return SQLITE_OK
  default:
    // A reader may not end the snapshot, change pragmas or attach a file.
    return SQLITE_DENY
  }
}

/// Isolated to Store. No connection-local function is needed by a persistent
/// trigger, so external processes can use ordinary SQLite connections.
final class SQLite {
  private let db: OpaquePointer
  let readOnly: Bool
  var hasSyncStorage = false
  init(file: URL?, readOnly: Bool) throws {
    self.readOnly = readOnly
    var opened: OpaquePointer?
    let flags = readOnly ? SQLITE_OPEN_READONLY : SQLITE_OPEN_CREATE | SQLITE_OPEN_READWRITE
    let rc = sqlite3_open_v2(file?.path ?? ":memory:", &opened, flags | SQLITE_OPEN_NOMUTEX, nil)
    guard rc == SQLITE_OK, let opened else {
      let error = opened.map { String(cString: sqlite3_errmsg($0)) } ?? "Could not open the SQLite database."
      sqlite3_close_v2(opened)
      throw MofuError.sqlite(rc, error)
    }
    db = opened
    sqlite3_busy_timeout(db, 5000)
    if file != nil && !readOnly {
      try run("PRAGMA journal_mode=WAL")
      var enabled: Int32 = 1
      sqlite3_file_control(db, "main", SQLITE_FCNTL_PERSIST_WAL, &enabled)
    }
    try run("PRAGMA foreign_keys=ON")
  }
  deinit { sqlite3_close_v2(db) }
  var changes: Int64 { sqlite3_total_changes64(db) }
  var inTransaction: Bool { sqlite3_get_autocommit(db) == 0 }
  func application<T>(_ body: () throws -> T) throws -> T {
    let rc = sqlite3_set_authorizer(db, applicationSQL, nil)
    guard rc == SQLITE_OK else { throw error(rc) }
    defer { sqlite3_set_authorizer(db, nil, nil) }
    return try body()
  }
  private func error(_ code: Int32) -> MofuError {
    let message = String(cString: sqlite3_errmsg(db))
    if message.contains("mofu: out of step") { return .outOfStep }
    return .sqlite(code, message)
  }
  func transaction<T>(_ body: () throws -> T) throws -> T {
    guard !readOnly else { throw MofuError.readOnly }
    try run("BEGIN IMMEDIATE")
    do {
      let value = try body()
      try run("COMMIT")
      return value
    } catch {
      _ = try? run("ROLLBACK")
      throw error
    }
  }

  func snapshot<T>(_ body: () throws -> T) throws -> T {
    try run("BEGIN DEFERRED")
    do {
      let result = try body()
      try run("COMMIT")
      return result
    } catch {
      _ = try? run("ROLLBACK")
      throw error
    }
  }

  func tracking<T>(_ body: () throws -> T) throws -> (T, Set<String>) {
    let tracker = TablesRead()
    return try withExtendedLifetime(tracker) {
      let rc = sqlite3_set_authorizer(db, recordReads, Unmanaged.passUnretained(tracker).toOpaque())
      guard rc == SQLITE_OK else { throw error(rc) }
      defer { sqlite3_set_authorizer(db, nil, nil) }
      let value = try body()
      return (value, tracker.names)
    }
  }

  @discardableResult
  func run(
    _ sql: String, _ args: [SQLValue] = [], reading: Bool = false, trace: ReadTrace? = nil
  ) throws -> [MofuRow] {
    let start = trace == nil ? nil : ContinuousClock.now
    var stmt: OpaquePointer?
    var extra = false
    let rc = sql.withCString { text in
      var tail: UnsafePointer<CChar>?
      let code = sqlite3_prepare_v2(db, text, -1, &stmt, &tail)
      if code == SQLITE_OK, let tail {
        extra = !String(cString: tail).trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
      }
      return code
    }
    defer { sqlite3_finalize(stmt) }
    guard rc == SQLITE_OK else { throw error(rc) }
    guard let stmt, !extra, !sql.utf8.contains(0) else { throw MofuError.value("Expected one SQL statement.") }
    if reading && sqlite3_stmt_readonly(stmt) == 0 { throw MofuError.readOnly }
    guard sqlite3_bind_parameter_count(stmt) == args.count else {
      throw MofuError.value("Incorrect number of SQLite parameters.")
    }
    let transient = unsafeBitCast(-1, to: sqlite3_destructor_type.self)
    for (i, arg) in args.enumerated() {
      let at = Int32(i + 1)
      let code: Int32
      switch arg {
      case .null: code = sqlite3_bind_null(stmt, at)
      case .integer(let n): code = sqlite3_bind_int64(stmt, at, n)
      case .real(let n): code = sqlite3_bind_double(stmt, at, n)
      case .text(let s):
        code = s.withCString { sqlite3_bind_text64(stmt, at, $0, UInt64(s.utf8.count), transient, UInt8(SQLITE_UTF8)) }
      case .blob(let data):
        code =
          data.isEmpty
          ? sqlite3_bind_zeroblob(stmt, at, 0)
          : data.withUnsafeBytes {
            sqlite3_bind_blob64(stmt, at, $0.baseAddress, UInt64($0.count), transient)
          }
      }
      guard code == SQLITE_OK else { throw error(code) }
    }
    let columns = 0..<sqlite3_column_count(stmt)
    let names = columns.map { String(cString: sqlite3_column_name(stmt, $0)) }
    var rows: [MofuRow] = []
    while true {
      let step = sqlite3_step(stmt)
      if step == SQLITE_DONE {
        if let trace, let start {
          let duration = start.duration(to: .now)
          let plan = sqlite3_stmt_isexplain(stmt) == 0 ? try run("EXPLAIN QUERY PLAN " + sql, args, reading: true) : []
          try trace.record(sql, parameters: args.count, rows: rows.count, duration: duration, plan: plan)
        }
        return rows
      }
      if step != SQLITE_ROW { throw error(step) }
      let values = columns.map { i -> SQLValue in
        switch sqlite3_column_type(stmt, i) {
        case SQLITE_INTEGER: return .integer(sqlite3_column_int64(stmt, i))
        case SQLITE_FLOAT: return .real(sqlite3_column_double(stmt, i))
        case SQLITE_BLOB:
          guard let ptr = sqlite3_column_blob(stmt, i) else { return .blob(Data()) }
          return .blob(Data(bytes: ptr, count: Int(sqlite3_column_bytes(stmt, i))))
        case SQLITE_TEXT:
          let bytes = UnsafeBufferPointer(start: sqlite3_column_text(stmt, i), count: Int(sqlite3_column_bytes(stmt, i)))
          return .text(String(decoding: bytes, as: UTF8.self))
        default: return .null
        }
      }
      rows.append(MofuRow(columns: names, values: values))
    }
  }
}
