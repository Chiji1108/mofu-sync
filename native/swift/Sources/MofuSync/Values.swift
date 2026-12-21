import Foundation

public enum MofuError: Error, Sendable, Equatable, LocalizedError {
  case sqlite(Int32, String)
  case schema(String)
  case value(String)
  case unavailable(String)
  /// The response body and actor URL stay out of diagnostics.
  case http(status: Int, requestID: String?, retryAfter: String?)
  case invalidResponse(String)
  case notSignedIn, accessDenied, ended, incompatible, differentAccount, outOfStep
  case localConflict
  case replicaChanged
  case pending(writes: Int, uploads: Int)
  case readOnly

  public var errorDescription: String? {
    switch self {
    case .sqlite(let code, let message): "SQLite error \(code). \(message)"
    case .schema(let s), .value(let s), .unavailable(let s), .invalidResponse(let s): s
    case .http(let status, let requestID, _):
      "Sync returned HTTP \(status)." + (requestID.map { " Request \($0)" } ?? "")
    case .notSignedIn: "Sign in before connecting."
    case .accessDenied: "This account no longer has access."
    case .ended: "The actor was deleted."
    case .incompatible: "The server does not accept this schema."
    case .differentAccount: "This database belongs to another account. Use a file per account."
    case .localConflict: "SQLite rejected a received change. Check local constraints and existing keys, then retry sync."
    case .replicaChanged:
      "The replica marker is missing or different. Keep a backup and open with recoverCopy: true to quarantine pending writes."
    case .outOfStep: "The actor changed while syncing. Refresh to take a new snapshot."
    case .pending(let n, let f): "This device has \(n) unconfirmed writes and \(f) uploads."
    case .readOnly: "The database is read-only."
    }
  }
}

/// SQLite values used for parameter binding, including raw queries.
public enum SQLValue: Hashable, Sendable, ExpressibleByIntegerLiteral, ExpressibleByStringLiteral, ExpressibleByFloatLiteral,
  ExpressibleByNilLiteral
{
  case null
  case integer(Int64)
  case real(Double)
  case text(String)
  case blob(Data)
  // Match SQLite BINARY comparisons. Swift String equality folds canonically
  // equivalent Unicode spellings, which may be distinct primary keys.
  public static func == (a: Self, b: Self) -> Bool {
    switch (a, b) {
    case (.null, .null): true
    case (.integer(let x), .integer(let y)): x == y
    case (.real(let x), .real(let y)): x == y
    case (.text(let x), .text(let y)): x.utf8.elementsEqual(y.utf8)
    case (.blob(let x), .blob(let y)): x == y
    default: false
    }
  }
  public func hash(into hasher: inout Hasher) {
    switch self {
    case .null: hasher.combine(0)
    case .integer(let n):
      hasher.combine(1)
      hasher.combine(n)
    case .real(let n):
      hasher.combine(2)
      hasher.combine(n)
    case .text(let s):
      hasher.combine(3)
      hasher.combine(Data(s.utf8))
    case .blob(let data):
      hasher.combine(4)
      hasher.combine(data)
    }
  }
  public init(integerLiteral value: Int64) { self = .integer(value) }
  public init(stringLiteral value: String) { self = .text(value) }
  public init(floatLiteral value: Double) { self = .real(value) }
  public init(nilLiteral: ()) { self = .null }
  public var string: String? {
    if case .text(let s) = self { return s }
    return nil
  }
  public var int: Int64? {
    if case .integer(let n) = self { return n }
    return nil
  }
}

public protocol MofuValue: Sendable {
  static func read(_ value: SQLValue) throws -> Self
  func sqlValue() throws -> SQLValue
}

extension String: MofuValue {
  public static func read(_ value: SQLValue) throws -> String {
    guard case .text(let s) = value else { throw MofuError.value("Expected text.") }
    return s
  }
  public func sqlValue() throws -> SQLValue { .text(self) }
}
extension Int64: MofuValue {
  public static func read(_ value: SQLValue) throws -> Int64 {
    guard case .integer(let n) = value else { throw MofuError.value("Expected an integer.") }
    return n
  }
  public func sqlValue() throws -> SQLValue { .integer(self) }
}
extension Double: MofuValue {
  public static func read(_ value: SQLValue) throws -> Double {
    switch value {
    case .real(let n): return n
    case .integer(let n): return Double(n)
    default: throw MofuError.value("Expected a real number.")
    }
  }
  public func sqlValue() throws -> SQLValue {
    guard isFinite else { throw MofuError.value("Expected a finite number.") }
    return .real(self)
  }
}
extension Bool: MofuValue {
  public static func read(_ value: SQLValue) throws -> Bool {
    guard let n = value.int, n == 0 || n == 1 else { throw MofuError.value("Expected 0 or 1.") }
    return n != 0
  }
  public func sqlValue() throws -> SQLValue { .integer(self ? 1 : 0) }
}
extension Data: MofuValue {
  public static func read(_ value: SQLValue) throws -> Data {
    guard case .blob(let data) = value else { throw MofuError.value("Expected bytes.") }
    return data
  }
  public func sqlValue() throws -> SQLValue { .blob(self) }
}
extension Optional: MofuValue where Wrapped: MofuValue {
  public static func read(_ value: SQLValue) throws -> Self { value == .null ? nil : try Wrapped.read(value) }
  public func sqlValue() throws -> SQLValue { try self?.sqlValue() ?? .null }
}

public typealias MofuSet = [MofuElement]
public typealias MofuMap = [String: MofuScalar]

public enum MofuElement: Codable, Sendable, Hashable, ExpressibleByStringLiteral, ExpressibleByIntegerLiteral,
  ExpressibleByFloatLiteral
{
  case text(String)
  case integer(Int64)
  case real(Double)
  public init(stringLiteral value: String) { self = .text(value) }
  public init(integerLiteral value: Int64) { self = .integer(value) }
  public init(floatLiteral value: Double) { self = .real(value) }
  public init(from decoder: any Decoder) throws {
    let c = try decoder.singleValueContainer()
    if let v = try? c.decode(String.self) {
      self = .text(v)
    } else if let v = try? c.decode(Int64.self) {
      self = .integer(v)
    } else {
      self = .real(try c.decode(Double.self))
    }
  }
  public func encode(to encoder: any Encoder) throws {
    var c = encoder.singleValueContainer()
    switch self {
    case .text(let v): try c.encode(v)
    case .integer(let v): try c.encode(v)
    case .real(let v): try c.encode(v)
    }
  }
}
public enum MofuScalar: Codable, Sendable, Hashable, ExpressibleByStringLiteral, ExpressibleByIntegerLiteral,
  ExpressibleByFloatLiteral, ExpressibleByBooleanLiteral, ExpressibleByNilLiteral
{
  case text(String)
  case integer(Int64)
  case real(Double)
  case boolean(Bool)
  case null
  public init(stringLiteral value: String) { self = .text(value) }
  public init(integerLiteral value: Int64) { self = .integer(value) }
  public init(floatLiteral value: Double) { self = .real(value) }
  public init(booleanLiteral value: Bool) { self = .boolean(value) }
  public init(nilLiteral: ()) { self = .null }
  public init(from decoder: any Decoder) throws {
    let c = try decoder.singleValueContainer()
    if c.decodeNil() {
      self = .null
    } else if let v = try? c.decode(String.self) {
      self = .text(v)
    } else if let v = try? c.decode(Bool.self) {
      self = .boolean(v)
    } else if let v = try? c.decode(Int64.self) {
      self = .integer(v)
    } else {
      self = .real(try c.decode(Double.self))
    }
  }
  public func encode(to encoder: any Encoder) throws {
    var c = encoder.singleValueContainer()
    switch self {
    case .text(let v): try c.encode(v)
    case .integer(let v): try c.encode(v)
    case .real(let v): try c.encode(v)
    case .boolean(let v): try c.encode(v)
    case .null: try c.encodeNil()
    }
  }
}
public struct MofuAttachment: Codable, Sendable, Equatable {
  public let id: String
  public let size: Int64
  public let type: String
  public var name: String?
  public var meta: JSONValue?
  public init(id: String, size: Int64, type: String, name: String? = nil, meta: JSONValue? = nil) {
    self.id = id
    self.size = size
    self.type = type
    self.name = name
    self.meta = meta
  }
}

public protocol MofuJSON: Codable, MofuValue {}
extension MofuJSON {
  public static func read(_ value: SQLValue) throws -> Self {
    try JSONDecoder().decode(Self.self, from: Data(String.read(value).utf8))
  }
  public func sqlValue() throws -> SQLValue { .text(try jsonString(self)) }
}
extension MofuAttachment: MofuJSON {}
extension Array: MofuJSON, MofuValue where Element == MofuElement {}
extension Dictionary: MofuJSON, MofuValue where Key == String, Value == MofuScalar {}

public enum JSONValue: Sendable, Equatable, Codable {
  case null
  case boolean(Bool)
  case integer(Int64)
  case real(Double)
  case string(String)
  case array([JSONValue])
  case object([String: JSONValue])
  public init(from decoder: any Decoder) throws {
    let c = try decoder.singleValueContainer()
    if c.decodeNil() {
      self = .null
    } else if let v = try? c.decode(String.self) {
      self = .string(v)
    } else if let v = try? c.decode(Bool.self) {
      self = .boolean(v)
    } else if let v = try? c.decode(Int64.self) {
      self = .integer(v)
    } else if let v = try? c.decode(Double.self) {
      self = .real(v)
    } else if let v = try? c.decode([JSONValue].self) {
      self = .array(v)
    } else {
      self = .object(try c.decode([String: JSONValue].self))
    }
  }
  public func encode(to encoder: any Encoder) throws {
    var c = encoder.singleValueContainer()
    switch self {
    case .null: try c.encodeNil()
    case .string(let s): try c.encode(s)
    case .boolean(let b): try c.encode(b)
    case .integer(let n): try c.encode(n)
    case .real(let n): try c.encode(n)
    case .array(let a): try c.encode(a)
    case .object(let o): try c.encode(o)
    }
  }
  init(_ text: String) throws { self = try JSONDecoder().decode(Self.self, from: Data(text.utf8)) }
  public var string: String? {
    if case .string(let v) = self { return v }
    return nil
  }
  public var int: Int64? {
    if case .integer(let v) = self { return v }
    return nil
  }
  public var list: [Self] {
    if case .array(let v) = self { return v }
    return []
  }
  public var fields: [String: Self] {
    if case .object(let v) = self { return v }
    return [:]
  }
  public subscript(_ key: String) -> Self { fields[key] ?? .null }
  func text() throws -> String {
    guard let string else { throw MofuError.value("Expected a string in a sync record.") }
    return string
  }
  func number() throws -> Int64 {
    guard let int else { throw MofuError.value("Expected an integer in a sync record.") }
    return int
  }
  func parameter() throws -> SQLValue { .text(try jsonString(self)) }
}

func jsonString(_ value: some Encodable) throws -> String {
  let encoder = JSONEncoder()
  encoder.outputFormatting = [.withoutEscapingSlashes, .sortedKeys]
  return String(decoding: try encoder.encode(value), as: UTF8.self)
}
