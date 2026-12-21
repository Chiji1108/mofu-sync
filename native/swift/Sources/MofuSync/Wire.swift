import Foundation
import SwiftProtobuf

extension Data {
  init(hex: String) throws {
    guard hex.utf8.count.isMultiple(of: 2) else { throw MofuError.value("Odd number of hex digits.") }
    var bytes = Data(capacity: hex.utf8.count / 2)
    var high: UInt8?
    for c in hex.utf8 {
      let n: UInt8
      switch c {
      case 48...57: n = c - 48
      case 65...70: n = c - 55
      case 97...102: n = c - 87
      default: throw MofuError.value("Invalid hex digit.")
      }
      if let h = high {
        bytes.append((h << 4) | n)
        high = nil
      } else {
        high = n
      }
    }
    self = bytes
  }
  var hex: String {
    let digits = Array("0123456789abcdef".utf8)
    var bytes = [UInt8]()
    bytes.reserveCapacity(count * 2)
    for byte in self {
      bytes.append(digits[Int(byte >> 4)])
      bytes.append(digits[Int(byte & 15)])
    }
    return String(decoding: bytes, as: UTF8.self)
  }
}

extension JSONValue {
  static func version(_ n: UInt64) throws -> JSONValue {
    guard n <= 9_007_199_254_740_991 else { throw MofuError.invalidResponse("Version out of range.") }
    return .integer(Int64(n))
  }
  func unsigned() throws -> UInt64 {
    guard let n = int, n >= 0 else { throw MofuError.value("Expected an unsigned integer.") }
    return UInt64(n)
  }
  func wire(blob: Bool = false) throws -> Mofu_V1_Value {
    var result = Mofu_V1_Value()
    switch self {
    case .null: break
    case .integer(let n): result.integer = n
    case .real(let n): result.real = n
    case .string(let s):
      if blob { result.blob = try Data(hex: s) } else { result.text = s }
    default: throw MofuError.value("Invalid SQLite value in an operation.")
    }
    return result
  }
}

extension Mofu_V1_Value {
  var json: JSONValue {
    switch kind {
    case .integer(let v): .integer(v)
    case .real(let v): .real(v)
    case .text(let v): .string(v)
    case .blob(let v): .string(v.hex)
    case nil: .null
    }
  }
}

extension Mofu_V1_FromDevice {
  func framed() throws -> Data {
    let message = try serializedData()
    guard !message.isEmpty && message.count <= 32 * 1024 * 1024 else {
      throw MofuError.value("Invalid Mofu message length.")
    }
    var count = UInt32(message.count).bigEndian
    return withUnsafeBytes(of: &count) { Data($0) } + message
  }
  static func hello(_ row: JSONValue, definition: Projection) throws -> Self {
    var message = Self()
    var h = Mofu_V1_Hello()
    h.client = try row["client"].text()
    h.account = try row["account"].text()
    guard !h.account.isEmpty else { throw MofuError.notSignedIn }
    h.contract = try Data(hex: definition.digest)
    if let id = row["actor"].string { h.actor = id }
    if let identity = row["syncedIdentity"].string { h.syncedIdentity = identity }
    if row["cursor"] != .null { h.cursor = try row["cursor"].unsigned() }
    message.hello = h
    return message
  }

  static func push(_ batch: JSONValue, definition: Projection) throws -> Self {
    var push = Mofu_V1_Push()
    push.batch = try batch["batch"].unsigned()
    push.own = try batch["own"].list.map { v in
      guard v.list.count >= 2 else { throw MofuError.value("Invalid local version span.") }
      var span = Mofu_V1_Span()
      span.after = try v.list[0].unsigned()
      span.through = try v.list[1].unsigned()
      return span
    }
    var names: [String: Int] = [:]
    for op in batch["ops"].list {
      let table = try op["table"].text()
      if names[table] == nil {
        guard let spec = definition.tables[table] else { throw MofuError.schema("Unknown table " + table) }
        var name = Mofu_V1_Names()
        name.table = table
        name.columns = try spec["columns"].list.map { try $0["name"].text() }
        names[table] = push.names.count
        push.names.append(name)
      }
      let index = names[table]!
      let columns = push.names[index].columns
      let blobs = definition.blobs[table] ?? []
      var item = Mofu_V1_Operation()
      item.seq = try op["seq"].unsigned()
      item.table = UInt32(index)
      item.gen = try Data(hex: op["gen"].text())
      item.key.values = try op["key"].list.map { try $0.wire() }
      if op["atomic"] != .null { item.atomic = try op["atomic"].unsigned() }
      switch op["kind"].string {
      case "insert":
        var insert = Mofu_V1_Operation.Insert()
        insert.seen = try op["seen"].unsigned()
        if let v = op["at"].int { insert.at = v }
        if let v = op["after"].string { insert.after = try Data(hex: v) }
        if let v = op["parent"].string { insert.parent = try Data(hex: v) }
        for (i, c) in columns.enumerated() {
          guard let value = op["values"].fields[c] else { continue }
          var cell = Mofu_V1_Cell()
          cell.column = UInt32(i)
          switch try value.wire(blob: blobs.contains(c)).kind {
          case .integer(let v): cell.integer = v
          case .real(let v): cell.real = v
          case .text(let v): cell.text = v
          case .blob(let v): cell.blob = v
          case nil: break
          }
          insert.values.append(cell)
        }
        item.insert = insert
      case "update":
        var update = Mofu_V1_Operation.Update()
        if let at = op["at"].int { update.at = at }
        for (i, c) in columns.enumerated() {
          var write = Mofu_V1_Write()
          write.column = UInt32(i)
          for field in ["values", "amounts", "elements", "entries", "payloads"] {
            guard let v = op[field].fields[c] else { continue }
            if v["on"] != .null { write.on = try v["on"].unsigned() }
            switch field {
            case "values":
              write.assign.value = try v["value"].wire(blob: blobs.contains(c))
              write.assign.base = try v["base"].unsigned()
            case "amounts": write.amount = try v["amount"].wire()
            case "elements":
              write.elements.added = try v["added"].list.map { try $0.wire() }
              write.elements.removed = try v["removed"].list.map { try $0.wire() }
            case "entries":
              write.entries.removed = try v["removed"].list.map { try $0.text() }
              write.entries.set = try v["set"].fields.sorted { $0.key < $1.key }.map { key, value in
                var entry = Mofu_V1_Write.Entry()
                entry.key = key
                switch value {
                case .null: break
                case .integer(let n): entry.integer = n
                case .real(let n): entry.real = n
                case .string(let s): entry.text = s
                case .boolean(let b): entry.truth = b
                default: throw MofuError.value("A map holds scalar values.")
                }
                return entry
              }
            default: write.payload = try Data(hex: v["payload"].text())
            }
            update.writes.append(write)
          }
        }
        item.update = update
      case "delete": item.delete = .init()
      default: throw MofuError.value("Unknown change in the outbox.")
      }
      push.operations.append(item)
    }
    var message = Self()
    message.push = push
    return message
  }
}

extension Mofu_V1_Change {
  func json(_ names: [Mofu_V1_Names]) throws -> JSONValue {
    guard names.indices.contains(Int(table)), gen.count == 8 else {
      throw MofuError.invalidResponse("Expected a table and generation.")
    }
    let names = names[Int(table)]
    func column(_ i: UInt32) throws -> String {
      guard names.columns.indices.contains(Int(i)) else { throw MofuError.invalidResponse("Column index out of range.") }
      return names.columns[Int(i)]
    }
    var row: [String: JSONValue] = [
      "key": .array(key.values.map(\.json)), "table": .string(names.table), "gen": .string(gen.hex),
    ]
    let written: Mofu_V1_Written
    switch kind {
    case .delete:
      row["kind"] = .string("delete")
      return .object(row)
    case .insert(let i):
      row["kind"] = .string("insert")
      row["arrival"] = try .version(i.arrival)
      written = i.written
    case .update(let u):
      row["kind"] = .string("update")
      written = u.written
    case nil: throw MofuError.invalidResponse("Missing change kind.")
    }
    var values = [String: JSONValue]()
    for cell in written.values {
      let name = try column(cell.column)
      switch cell.value {
      case .text(let v): values[name] = .string(v)
      case .real(let v): values[name] = .real(v)
      case .integer(let v): values[name] = .integer(v)
      case .blob(let v): values[name] = .string(v.hex)
      case nil: values[name] = .null
      }
    }
    func versions(_ items: [Mofu_V1_ColumnVersion]) throws -> JSONValue {
      var result = [String: JSONValue]()
      for item in items { result[try column(item.column)] = try .version(item.version) }
      return .object(result)
    }
    row["values"] = .object(values)
    row["versions"] = try versions(written.versions)
    row["restarted"] = try versions(written.restarted)
    row["gens"] = .array(written.gens.map { .string($0.hex) })
    return .object(row)
  }
}

extension Mofu_V1_Changes {
  func info(_ welcome: Mofu_V1_Welcome) throws -> JSONValue {
    var result: [String: JSONValue] = [
      "actor": .string(welcome.actor), "identity": .string(welcome.identity), "version": try .version(version),
    ]
    if hasAfter { result["after"] = try .version(after) }
    if hasBatch {
      result["batch"] = try .object([
        "number": .version(batch.number), "after": .version(batch.after), "version": .version(batch.version),
      ])
      result["results"] = .array(
        try results.map { item in
          let outcome: String
          switch item.outcome {
          case .applied: outcome = "applied"
          case .rejected: outcome = "rejected"
          case .gone: outcome = "gone"
          case .reset: outcome = "reset"
          default: throw MofuError.invalidResponse("Invalid operation outcome.")
          }
          var fields: [JSONValue] = [try .version(item.seq), .string(outcome)]
          if item.hasReason { fields.append(.string(item.reason)) }
          return .array(fields)
        })
    }
    return .object(result)
  }
}

extension Mofu_V1_Page {
  func info(table: String) throws -> JSONValue {
    try .object([
      "table": .string(table), "version": .version(version),
      "ranges": .array(
        ranges.map {
          try .object([
            "partition": $0.partition.json, "after": .version($0.after),
            "through": $0.hasThrough ? .version($0.through) : .null,
          ])
        }),
    ])
  }
}
