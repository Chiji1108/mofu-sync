import Foundation
import MofuSync

package func require(_ ok: Bool) throws {
  guard ok else { throw MofuError.value("Invalid collaboration operation or selection.") }
}

package func checkRange(_ start: Int, _ length: Int, _ limit: Int) throws {
  try require(start >= 0 && length >= 0 && start <= limit && length <= limit - start)
}

/// Keys order by causal clock, then random suffix. Preserve the original
/// bytes of every operation when another device writes the same value.
package struct Log: Sendable, Equatable {
  private var entries: [String: String] = [:]
  package init() {}
  package init(_ value: SQLValue) throws {
    entries = try JSONDecoder().decode([String: String].self, from: Data(String.read(value).utf8))
  }
  package func value() throws -> SQLValue {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
    return .text(String(decoding: try encoder.encode(entries), as: UTF8.self))
  }
  package func each(_ body: (String, [String]) throws -> Void) throws {
    var clock = 0
    for id in entries.keys.sorted() {
      guard id.utf8.count == 40, id.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }),
        let time = Int(id.prefix(8), radix: 16), time > 0, time <= clock + 1
      else {
        throw MofuError.value("Invalid operation id.")
      }
      clock = time
      let parts = try JSONDecoder().decode([String].self, from: Data(entries[id]!.utf8))
      try require(!parts.isEmpty)
      try body(id, parts)
    }
  }
  package func appending(_ operation: [String]) throws -> Self {
    let clock = entries.keys.max().flatMap { Int($0.prefix(8), radix: 16) } ?? 0
    let key = String(format: "%08x", clock + 1) + UUID().uuidString.lowercased().replacingOccurrences(of: "-", with: "")
    var next = self
    let encoder = JSONEncoder()
    encoder.outputFormatting = .withoutEscapingSlashes
    next.entries[key] = String(decoding: try encoder.encode(operation), as: UTF8.self)
    return next
  }
  package func merged(_ other: Self) throws -> Self {
    var result = self
    try result.entries.merge(other.entries) { a, b in
      try require(a.utf8.elementsEqual(b.utf8))
      return a
    }
    return result
  }
}

package struct SequenceIndex<Value> {
  private var children: [String: [String]] = [:]
  package var entries: [String: Value] = [:]
  package init() {}

  package mutating func insert(_ key: String, after parent: String, _ value: Value) throws {
    try require(parent.isEmpty || entries[parent] != nil)
    entries[key] = value
    children[parent, default: []].append(key)
  }

  package func walk(_ visit: (String, Value) -> Void) {
    var stack = children[""] ?? []
    while let id = stack.popLast() {
      visit(id, entries[id]!)
      if let children = children[id] { stack += children }
    }
  }
}
