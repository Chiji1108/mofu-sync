import Foundation
import MofuSync

public enum EscrowError: Error, Equatable {
  case invalid
  case insufficientRights(available: Int64)
}

/// The server grants rights to one installation. The totals can be stale
/// offline. Only the installation's own rights may be spent.
public struct Escrow: MofuValue, Equatable {
  public let capacity: Int64
  public let remaining: Int64
  public let unallocated: Int64
  private let ledger: [String: String]
  private var grants: [String: Int64] = [:]
  private var used: [String: Int64] = [:]

  private static func check(_ condition: Bool) throws {
    guard condition else { throw EscrowError.invalid }
  }
  private static func safe(_ n: Int64) throws -> Int64 {
    try check(n >= 0 && n <= 9_007_199_254_740_991)
    return n
  }
  private static func number(_ text: String?) throws -> Int64 {
    guard let text, let n = Int64(text), String(n) == text else { throw EscrowError.invalid }
    return try safe(n)
  }
  private static func id(_ key: String) throws {
    try check(
      (1...96).contains(key.utf8.count)
        && key.utf8.allSatisfy {
          (65...90).contains($0) || (97...122).contains($0) || (48...57).contains($0) || $0 == 95 || $0 == 45
        })
  }
  private static func event(_ raw: String) throws -> [String] {
    let event = try JSONDecoder().decode([String].self, from: Data(raw.utf8))
    try check(event.count == 4)
    return event
  }
  private init(_ ledger: [String: String]) throws {
    self.ledger = ledger
    capacity = try Self.number(ledger["capacity"])
    var allocated: Int64 = 0
    var spent: Int64 = 0
    var returned: Int64 = 0
    var restocked: Int64 = 0
    var intervals: [String: [(Int64, Int64)]] = [:]
    for (key, raw) in ledger where key != "capacity" {
      try Self.check(key.hasPrefix("op:"))
      try Self.id(String(key.dropFirst(3)))
      let event = try Self.event(raw)
      let kind = event[0]
      let device = event[1]
      let offset = try Self.number(event[2])
      let units = try Self.number(event[3])
      try Self.check(units > 0)
      if kind == "refill" {
        try Self.check(device.isEmpty && offset == 0)
        restocked = try Self.safe(restocked + units)
        continue
      }
      try Self.id(device)
      switch kind {
      case "grant":
        try Self.check(offset == 0)
        allocated = try Self.safe(allocated + units)
        grants[device, default: 0] += units
      case "spend", "release":
        intervals[device, default: []].append((offset, units))
        if kind == "spend" { spent = try Self.safe(spent + units) } else { returned = try Self.safe(returned + units) }
      default: throw EscrowError.invalid
      }
    }
    for (device, entries) in intervals {
      var cursor: Int64 = 0
      for (offset, units) in entries.sorted(by: { $0.0 < $1.0 }) {
        try Self.check(cursor == offset)
        cursor = try Self.safe(offset + units)
      }
      try Self.check(cursor <= grants[device, default: 0])
      used[device] = cursor
    }
    try Self.check(restocked <= spent)
    remaining = try Self.safe(capacity - (spent - restocked))
    unallocated = try Self.safe(remaining - (allocated - spent - returned))
  }
  public static func read(_ value: SQLValue) throws -> Self {
    try Self(JSONDecoder().decode([String: String].self, from: Data(String.read(value).utf8)))
  }
  public func sqlValue() throws -> SQLValue {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
    return .text(String(decoding: try encoder.encode(ledger), as: UTF8.self))
  }
  public func available(on installation: String) -> Int64 {
    grants[installation, default: 0] - used[installation, default: 0]
  }
  public func spending(_ units: Int64, on installation: String, requestID: String) throws -> Self {
    try use("spend", installation, units, requestID)
  }
  public func releasing(_ units: Int64, on installation: String, requestID: String) throws -> Self {
    try use("release", installation, units, requestID)
  }
  private func use(_ kind: String, _ device: String, _ units: Int64, _ request: String) throws -> Self {
    try Self.id(device)
    try Self.id(request)
    try Self.check(units > 0)
    let key = "op:" + request
    if let existing = ledger[key] {
      let e = try Self.event(existing)
      try Self.check(e[0] == kind && e[1] == device && e[3] == String(units))
      return self
    }
    let rights = available(on: device)
    guard units <= rights else { throw EscrowError.insufficientRights(available: rights) }
    var next = ledger
    let event = [kind, device, String(used[device, default: 0]), String(units)]
    next[key] = String(decoding: try JSONEncoder().encode(event), as: UTF8.self)
    return try Self(next)
  }
}
