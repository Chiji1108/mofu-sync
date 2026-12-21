import MofuSync

public struct ColorCode: MofuValue, Equatable {
  public let hex: String

  public init(_ hex: String) throws {
    guard hex.utf8.count == 7, hex.hasPrefix("#"),
      hex.utf8.dropFirst().allSatisfy({ "0123456789ABCDEF".utf8.contains($0) })
    else { throw MofuError.value("Expected #RRGGBB") }
    self.hex = hex
  }

  public static func read(_ value: SQLValue) throws -> Self {
    try Self(String.read(value))
  }

  public func sqlValue() throws -> SQLValue { .text(hex) }
}
