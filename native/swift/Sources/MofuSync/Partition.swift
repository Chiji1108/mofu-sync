import Foundation

extension SQLValue {
  var keyValue: JSONValue {
    get throws {
      switch self {
      case .text(let s): return .string(s)
      case .integer(let n): return .integer(n)
      case .real(let n) where n.isFinite: return .real(n)
      case .null: return .null
      default: throw MofuError.value("A key or partition needs text or a finite number.")
      }
    }
  }
}

public struct MofuKey<Row: MofuRecord>: Sendable {
  let values: [any MofuValue]
  public init(_ values: [any MofuValue]) { self.values = values }
}

extension SyncedActor {
  public nonisolated func partition<R: MofuRecord>(_ table: MofuTable<R>, _ value: SQLValue = .null) throws -> Partition {
    guard table.actor == definition.name, let spec = definition.tables[table.name],
      spec["partitionBy"] != .null || spec["paged"] == .boolean(true)
    else {
      throw MofuError.schema("This table does not have partitions or pages in this actor.")
    }
    if (spec["partitionBy"] == .null) != (value == .null) {
      throw MofuError.value("Check the partition value for " + table.name)
    }
    return Partition(actor: self, table: table.name, value: try value.keyValue, paged: spec["paged"] == .boolean(true))
  }

  /// Fetch a page table by primary key, including rows it carries with it.
  public func loadRows<R: MofuRecord>(_ table: MofuTable<R>, keys: [MofuKey<R>]) async throws {
    guard table.actor == definition.name, let spec = definition.tables[table.name],
      spec["partitionBy"] != .null || spec["paged"] == .boolean(true)
    else {
      throw MofuError.schema("Load keys of a paged or partitioned table.")
    }
    var remaining = try keys.map { key -> Mofu_V1_Key in
      guard key.values.count == spec["key"].list.count else { throw MofuError.value("Wrong key size for " + table.name) }
      var item = Mofu_V1_Key()
      item.values = try key.values.map { try $0.sqlValue().keyValue.wire() }
      return item
    }
    while !remaining.isEmpty {
      var ask = Mofu_V1_Ask()
      ask.request = 1
      ask.table = table.name
      ask.keys.keys = Array(remaining.prefix(100))
      let page = try await perform(ask)
      guard let page else { throw MofuError.invalidResponse("Expected a page.") }
      let read =
        page.gone
        + page.rows.filter { item in
          page.names.indices.contains(Int(item.table)) && page.names[Int(item.table)].table == table.name
        }.map(\.key)
      let before = remaining.count
      remaining.removeAll { read.contains($0) }
      if remaining.count == before { throw MofuError.invalidResponse("The page answered no keys.") }
    }
  }
}

public struct Partition: Sendable {
  let actor: SyncedActor
  let table: String
  let value: JSONValue
  let paged: Bool

  public func ranges() async throws -> [HeldRange] {
    try await actor.store.ranges(actor.name, table, value)
  }
  public func watchRanges() -> AsyncThrowingStream<[HeldRange], any Error> {
    observe(store: actor.store) { try await self.ranges() }
  }

  private func ask(_ side: Mofu_V1_Ask.Partition.OneOf_Side? = nil) async throws {
    var request = Mofu_V1_Ask()
    request.request = 1
    request.table = table
    request.partition.partition = try value.wire()
    request.partition.side = side
    try await actor.perform(request)
  }
  /// A previously loaded range is available offline.
  public func loadNewest() async throws {
    let list = try await ranges()
    if list.last?.through != nil || list.isEmpty {
      try await ask()
    }
    if !paged {
      while let head = try await ranges().last, head.hasOlder {
        try await loadOlder(head)
      }
    }
  }
  public func loadOlder(_ range: HeldRange? = nil) async throws {
    let list = try await ranges()
    guard let held = range ?? list.last else { return try await loadNewest() }
    if held.after > 0 && !list.contains(where: { $0.after < held.after && ($0.through ?? Int64.max) >= held.after }) {
      try await ask(.before(UInt64(held.after)))
    }
  }
  public func loadNewer(_ range: HeldRange) async throws {
    guard let through = range.through else { return }
    if try await !ranges().contains(where: { $0.after <= through && ($0.through ?? Int64.max) > through }) {
      try await ask(.after(UInt64(through)))
    }
  }
  public func loadAround(_ version: Int64) async throws {
    guard version >= 0 else { throw MofuError.value("Arrival cannot be negative.") }
    try await loadNewest()
    if version > 0 { try await loadOlder(HeldRange(after: version, through: nil)) }
    try await loadNewer(HeldRange(after: version, through: version))
  }
}
