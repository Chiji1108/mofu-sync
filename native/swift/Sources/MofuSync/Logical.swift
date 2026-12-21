import Foundation

/// A nominal identity. The schema generator supplies a separate tag per
/// domain. A referenced id uses its target's tag even on a partial device.
public struct MofuID<Domain>: MofuValue, Hashable, Sendable, CustomStringConvertible {
  public let rawValue: String
  public init(_ rawValue: String = UUID().uuidString.lowercased()) throws {
    guard !rawValue.isEmpty, !rawValue.utf8.contains(0) else { throw MofuError.value("Invalid text id.") }
    self.rawValue = rawValue
  }
  public static func random() -> Self { Self(uuid: UUID()) }
  private init(uuid: UUID) { rawValue = uuid.uuidString.lowercased() }
  public var description: String { rawValue }
  public static func == (lhs: Self, rhs: Self) -> Bool { lhs.rawValue.utf8.elementsEqual(rhs.rawValue.utf8) }
  public func hash(into hasher: inout Hasher) { hasher.combine(Data(rawValue.utf8)) }
  public static func read(_ value: SQLValue) throws -> Self { try .init(String.read(value)) }
  public func sqlValue() -> SQLValue { .text(rawValue) }
}

/// An enum in the schema stores its original wire spelling, even when its
/// Swift case needed escaping.
public protocol MofuEnum: MofuValue, RawRepresentable where RawValue == String {}
extension MofuEnum {
  public static func read(_ value: SQLValue) throws -> Self {
    guard let result = Self(rawValue: try String.read(value)) else { throw MofuError.value("Unknown enum case.") }
    return result
  }
  public func sqlValue() -> SQLValue { .text(rawValue) }
}

private func numbers(_ string: String, widths: [Int], separator: Character) throws -> [Int] {
  let parts = string.split(separator: separator, omittingEmptySubsequences: false)
  guard widths.count == parts.count else { throw MofuError.value("Invalid date or time.") }
  return try zip(parts, widths).map { part, width in
    guard part.utf8.count == width, part.utf8.allSatisfy({ 48...57 ~= $0 }), let n = Int(part) else {
      throw MofuError.value("Invalid date or time.")
    }
    return n
  }
}

/// A proleptic Gregorian calendar day without a time zone.
public struct MofuDate: MofuValue, Hashable, Comparable, CustomStringConvertible {
  public let year: Int
  public let month: Int
  public let day: Int

  public init(year: Int, month: Int, day: Int) throws {
    let leap = year % 4 == 0 && (year % 100 != 0 || year % 400 == 0)
    let lengths = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
    guard (1...9999).contains(year), (1...12).contains(month), (1...lengths[month - 1]).contains(day) else {
      throw MofuError.value("Invalid Gregorian date.")
    }
    self.year = year
    self.month = month
    self.day = day
  }
  public init(_ value: String) throws {
    let n = try numbers(value, widths: [4, 2, 2], separator: "-")
    try self.init(year: n[0], month: n[1], day: n[2])
  }
  public var description: String { String(format: "%04d-%02d-%02d", year, month, day) }
  public static func < (lhs: Self, rhs: Self) -> Bool { (lhs.year, lhs.month, lhs.day) < (rhs.year, rhs.month, rhs.day) }
  public static func read(_ value: SQLValue) throws -> Self { try .init(String.read(value)) }
  public func sqlValue() -> SQLValue { .text(description) }
}

/// A wall clock time at second precision, without a date or time zone.
public struct MofuTime: MofuValue, Hashable, Comparable, CustomStringConvertible {
  public let hour: Int
  public let minute: Int
  public let second: Int

  public init(hour: Int, minute: Int, second: Int = 0) throws {
    guard (0...23).contains(hour), (0...59).contains(minute), (0...59).contains(second) else {
      throw MofuError.value("Invalid wall clock time.")
    }
    self.hour = hour
    self.minute = minute
    self.second = second
  }
  public init(_ value: String) throws {
    let n = try numbers(value, widths: [2, 2, 2], separator: ":")
    try self.init(hour: n[0], minute: n[1], second: n[2])
  }
  public var description: String { String(format: "%02d:%02d:%02d", hour, minute, second) }
  public static func < (lhs: Self, rhs: Self) -> Bool {
    (lhs.hour, lhs.minute, lhs.second) < (rhs.hour, rhs.minute, rhs.second)
  }
  public static func read(_ value: SQLValue) throws -> Self { try .init(String.read(value)) }
  public func sqlValue() -> SQLValue { .text(description) }
}

extension Date: MofuValue {
  public static func read(_ value: SQLValue) throws -> Self {
    let milliseconds = try Int64.read(value)
    guard (-62_135_596_800_000...253_402_300_799_999).contains(milliseconds) else {
      throw MofuError.value("Date out of range.")
    }
    return Date(timeIntervalSince1970: Double(milliseconds) / 1000)
  }
  public func sqlValue() throws -> SQLValue {
    guard let n = Int64(exactly: (timeIntervalSince1970 * 1000).rounded()),
      (-62_135_596_800_000...253_402_300_799_999).contains(n)
    else {
      throw MofuError.value("Date out of range.")
    }
    return .integer(n)
  }
}
