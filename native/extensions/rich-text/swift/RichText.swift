import MofuOperations
import MofuSync

/// An immutable document. Offsets count Unicode scalars on all platforms.
public struct RichText: MofuValue, Equatable {
  public typealias Marks = [String: String]
  public struct Run: Sendable, Equatable {
    public var text: String
    public let marks: Marks
    public init(text: String, marks: Marks = [:]) {
      self.text = text
      self.marks = marks
    }
  }
  private struct Glyph: Sendable, Equatable {
    let id: String
    let offset: Int
    let char: Unicode.Scalar
    var marks: Marks
    var deleted = false
    var anchor: String { id + ":" + String(offset) }
  }
  private let log: Log
  private let glyphs: [Glyph]
  public var length: Int { glyphs.count }
  public var text: String { String(String.UnicodeScalarView(glyphs.map(\.char))) }
  public var runs: [Run] {
    var result: [Run] = []
    for glyph in glyphs {
      if result.last?.marks != glyph.marks {
        result.append(.init(text: "", marks: glyph.marks))
      }
      result[result.count - 1].text.unicodeScalars.append(glyph.char)
    }
    return result
  }
  public init() {
    log = Log()
    glyphs = []
  }
  public init(_ text: String, marks: Marks = [:]) throws {
    self = try Self().inserting(text, at: 0, marks: marks)
  }
  private static func mark(_ key: String) throws -> String {
    func letter(_ x: UInt8) -> Bool { (65...90).contains(x) || (97...122).contains(x) }
    try require(
      key.utf8.count <= 63 && letter(key.utf8.first ?? 0)
        && key.utf8.allSatisfy { letter($0) || (48...57).contains($0) || $0 == 45 || $0 == 95 })
    return key
  }
  private init(log: Log) throws {
    self.log = log
    var order = SequenceIndex<Glyph>()
    var work = 0
    try log.each { id, parts in
      let op = parts[0]
      if op == "i" {
        try require(parts.count >= 3 && parts.count % 2 == 1 && !parts[2].isEmpty)
        var marks: Marks = [:]
        for i in stride(from: 3, to: parts.count, by: 2) { marks[try Self.mark(parts[i])] = parts[i + 1] }
        var parent = parts[1]
        for (offset, char) in parts[2].unicodeScalars.enumerated() {
          try require(order.entries.count < 65536)
          let g = Glyph(id: id, offset: offset, char: char, marks: marks)
          try order.insert(g.anchor, after: parent, g)
          parent = g.anchor
        }
      } else {
        let n = op == "d" ? 1 : op == "u" ? 2 : 3
        try require(["m", "u", "d"].contains(op) && parts.count > n)
        let key = op == "d" ? "" : try Self.mark(parts[1])
        for span in parts.dropFirst(n) {
          let args = span.split(separator: ":", omittingEmptySubsequences: false)
          guard args.count == 3, let start = Int(args[1]), let length = Int(args[2]), length > 0,
            String(start) == args[1], String(length) == args[2]
          else { throw MofuError.value("Invalid text span.") }
          try checkRange(start, length, 65536)
          for i in start..<(start + length) {
            let at = String(args[0]) + ":" + String(i)
            guard var g = order.entries[at] else { throw MofuError.value("Unknown text anchor.") }
            if op == "d" {
              g.deleted = true
            } else {
              work += 1 + g.marks.count
              try require(work <= 1_000_000)
              g.marks[key] = op == "m" ? parts[2] : nil
            }
            order.entries[at] = g
          }
        }
      }
    }
    var visible: [Glyph] = []
    order.walk { _, glyph in if !glyph.deleted { visible.append(glyph) } }
    glyphs = visible
  }
  public static func read(_ value: SQLValue) throws -> Self { try Self(log: Log(value)) }
  public func sqlValue() throws -> SQLValue { try log.value() }
  public func merged(with other: Self) throws -> Self { try Self(log: log.merged(other.log)) }
  public func inserting(_ text: String, at index: Int, marks: Marks? = nil) throws -> Self {
    try checkRange(index, 0, length)
    if text.isEmpty { return self }
    let left = index == 0 ? nil : glyphs[index - 1]
    let attrs = marks ?? left?.marks ?? [:]
    let parts = ["i", left?.anchor ?? "", text] + attrs.keys.sorted().flatMap { [$0, attrs[$0]!] }
    return try Self(log: log.appending(parts))
  }
  public func deleting(_ range: Range<Int>) throws -> Self { try change(range, ["d"]) }
  public func formatting(_ range: Range<Int>, mark: String, value: String?) throws -> Self {
    try change(range, value.map { ["m", mark, $0] } ?? ["u", mark])
  }
  private func change(_ range: Range<Int>, _ parts: [String]) throws -> Self {
    try require(range.lowerBound >= 0 && range.upperBound <= length)
    if range.isEmpty { return self }
    var result = parts
    var i = range.lowerBound
    while i < range.upperBound {
      let first = glyphs[i]
      var count = 1
      while i + count < range.upperBound && glyphs[i + count].id == first.id
        && glyphs[i + count].offset == first.offset + count
      { count += 1 }
      result.append(first.anchor + ":" + String(count))
      i += count
    }
    return try Self(log: log.appending(result))
  }
}
