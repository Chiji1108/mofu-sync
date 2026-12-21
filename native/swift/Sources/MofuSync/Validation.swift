import Foundation

public struct MofuValidationIssue: Equatable, Sendable {
  public let table: String
  public let field: String
  /// The same keyword as in the schema and the TypeScript form result.
  public let code: String
  public let limit: Double?
}

public struct MofuValidationError: LocalizedError, Equatable, Sendable {
  public let issues: [MofuValidationIssue]

  public var errorDescription: String? {
    issues.map { $0.table + "." + $0.field + " violates " + $0.code }.joined(separator: "\n")
  }
}

/// Generated from the portable schema. Presence is separate from SQL NULL.
public struct MofuFieldRule: Hashable, Sendable {
  let name: String
  let required: Bool
  let nullable: Bool
  let limits: [String: Double]

  public init(_ name: String, required: Bool, nullable: Bool, limits: [String: Double] = [:]) {
    self.name = name
    self.required = required
    self.nullable = nullable
    self.limits = limits
  }

  func violation(_ value: SQLValue?, inserting: Bool) -> String? {
    guard let value else { return inserting && required ? "required" : nil }
    if value == .null { return nullable ? nil : "null" }
    let n: Double
    switch value {
    case .integer(let v):
      guard (-9_007_199_254_740_991...9_007_199_254_740_991).contains(v) else { return "type" }
      n = Double(v)
    case .real(let v):
      guard v.isFinite else { return "type" }
      n = v
    case .text(let text) where !limits.isEmpty:
      guard !text.utf8.contains(0) else { return "unicode" }
      // SQLite length() and JSON Schema count Unicode scalars, not grapheme clusters.
      n = Double(text.unicodeScalars.count)
    default: return nil
    }
    if let bound = limits["minLength"], n < bound { return "minLength" }
    if let bound = limits["maxLength"], n > bound { return "maxLength" }
    if let bound = limits["minimum"], n < bound { return "minimum" }
    if let bound = limits["exclusiveMinimum"], n <= bound { return "exclusiveMinimum" }
    if let bound = limits["maximum"], n > bound { return "maximum" }
    if let bound = limits["exclusiveMaximum"], n >= bound { return "exclusiveMaximum" }
    return nil
  }
}

extension MofuTable {
  /// Validate a full record without opening a database.
  public func validate(_ record: Row) throws {
    try validateRow(record.mofuValues())
  }

  func validateRow(_ values: [SQLValue]) throws {
    guard values.count == columns.count else { throw MofuError.schema("Wrong number of values for " + name) }
    try validateFields(Dictionary(uniqueKeysWithValues: zip(columns, values)), inserting: true)
  }

  /// Validate only the assigned values. Deltas are checked on the resulting row by SQLite.
  public func validate(_ edits: MofuAssignment<Row>...) throws {
    _ = try encoded(edits)
  }

  func encoded(_ edits: [MofuAssignment<Row>]) throws -> [SQLValue] {
    let values = try edits.map { try encode($0.value, field: $0.name) }
    var fields: [String: SQLValue] = [:]
    for (edit, value) in zip(edits, values) where !edit.increment { fields[edit.name] = value }
    try validateFields(fields, inserting: false)
    return values
  }

  public func encode(_ value: any MofuValue, field: String) throws -> SQLValue {
    do { return try value.sqlValue() }
    catch {
      throw MofuValidationError(issues: [.init(table: name, field: field, code: "type", limit: nil)])
    }
  }

  func validateFields(_ values: [String: SQLValue], inserting: Bool, implicitActor: Bool = false) throws {
    let issues = rules.compactMap { rule -> MofuValidationIssue? in
      if implicitActor && rule.name == actor && values[rule.name] == nil { return nil }
      guard let code = rule.violation(values[rule.name], inserting: inserting) else { return nil }
      return .init(table: name, field: rule.name, code: code, limit: rule.limits[code])
    }
    if !issues.isEmpty { throw MofuValidationError(issues: issues) }
  }

  func reportingChecks<T>(_ body: () throws -> T) throws -> T {
    do { return try body() }
    catch MofuError.sqlite(let number, let message) {
      for rule in rules where !rule.limits.isEmpty {
        for code in Array(rule.limits.keys) + ["type", "unicode"] {
          if message.hasSuffix("mofu:" + code + ":" + name + "." + rule.name) {
            let problem = MofuValidationIssue(table: name, field: rule.name, code: code, limit: rule.limits[code])
            throw MofuValidationError(issues: [problem])
          }
        }
      }
      throw MofuError.sqlite(number, message)
    }
  }
}
