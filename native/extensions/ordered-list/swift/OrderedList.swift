import MofuOperations
import MofuSync

/// Items keep their identity when moved. A value can be another row's key.
public struct OrderedList: MofuValue, Equatable {
  public struct Item: Sendable, Equatable, Identifiable {
    public let id: String
    public let value: String
    fileprivate let position: String
  }
  private let log: Log
  public let items: [Item]
  public var values: [String] { items.map(\.value) }

  public init() {
    log = Log()
    items = []
  }
  private init(_ log: Log) throws {
    self.log = log
    var order = SequenceIndex<String>()
    var positions: [String: String] = [:]
    var labels: [String: String] = [:]
    var deleted = Set<String>()
    try log.each { id, parts in
      try require(parts.count >= 2)
      let ref = parts[1]
      if parts[0] == "i" {
        try require(parts.count == 3)
        try order.insert(id, after: ref, id)
        positions[id] = id
        labels[id] = parts[2]
      } else {
        try require(positions[ref] != nil)
        switch parts[0] {
        case "m" where parts.count == 3 && order.entries[parts[2]] != ref:
          try order.insert(id, after: parts[2], ref)
          positions[ref] = id
        case "v" where parts.count == 3: labels[ref] = parts[2]
        case "d" where parts.count == 2: deleted.insert(ref)
        default: throw MofuError.value("Invalid list operation.")
        }
      }
    }
    var result: [Item] = []
    order.walk { position, id in
      if positions[id] == position && !deleted.contains(id) {
        result.append(Item(id: id, value: labels[id]!, position: position))
      }
    }
    items = result
  }
  public static func read(_ value: SQLValue) throws -> Self { try Self(Log(value)) }
  public func sqlValue() throws -> SQLValue { try log.value() }
  public func merged(with other: Self) throws -> Self { try Self(log.merged(other.log)) }
  public func inserting(_ value: String, at index: Int) throws -> Self {
    try checkRange(index, 0, items.count)
    return try Self(log.appending(["i", index == 0 ? "" : items[index - 1].position, value]))
  }
  public func appending(_ value: String) throws -> Self { try inserting(value, at: items.count) }
  public func moving(_ id: String, to index: Int) throws -> Self {
    let others = items.filter { $0.id != id }
    try require(others.count < items.count)
    try checkRange(index, 0, others.count)
    return try Self(log.appending(["m", id, index == 0 ? "" : others[index - 1].position]))
  }
  public func setting(_ id: String, to value: String) throws -> Self {
    try require(items.contains { $0.id == id })
    return try Self(log.appending(["v", id, value]))
  }
  public func removing(_ id: String) throws -> Self {
    try require(items.contains { $0.id == id })
    return try Self(log.appending(["d", id]))
  }
}
