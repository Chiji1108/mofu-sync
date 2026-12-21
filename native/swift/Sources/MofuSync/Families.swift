/// One root row and the matching children that exist on this replica.
public struct MofuFamily<Parent: MofuRecord, Child: Equatable & Sendable>: Equatable, Sendable {
  public let row: Parent
  public let children: [Child]
}

public protocol MofuChildSet<Parent, Child>: Sendable {
  associatedtype Parent: MofuRecord
  associatedtype Child: Equatable & Sendable
  var many: MofuMany<Parent, Child> { get }
}

private struct Edge: Hashable, Sendable {
  let from: String
  let table: String
  let columns: [String]
  let keys: [String]
  let actor: String?
  let left: Int
  let right: Int

  init<R>(_ from: String, to table: MofuTable<R>, left: Int, right: Int) {
    self.from = from
    self.table = table.name
    self.columns = table.columns
    self.keys = table.key
    self.actor = table.actor
    self.left = left
    self.right = right
  }
}

/// Construct paths from generated references so row decoding is always
/// determined by the schema, path and result type.
public struct MofuMany<Parent: MofuRecord, Child: Equatable & Sendable>: MofuChildSet, Hashable {
  fileprivate let edges: [Edge]
  fileprivate let read: @Sendable (ArraySlice<MofuRow>, Int) throws -> [Child]
  public var many: Self { self }
  public static func == (lhs: Self, rhs: Self) -> Bool { lhs.edges == rhs.edges }
  public func hash(into hasher: inout Hasher) { hasher.combine(edges) }

  fileprivate func group(
    _ rows: ArraySlice<MofuRow>, table: MofuTable<Parent>, offset: Int, key: Int
  ) throws -> [MofuFamily<Parent, Child>] {
    var result: [MofuFamily<Parent, Child>] = []
    var start = rows.startIndex
    let next = offset + table.columns.count
    while start < rows.endIndex {
      let fields = rows[start].values
      var end = start + 1
      while end < rows.endIndex, rows[end].values[key] == fields[key] { end += 1 }
      let row = try Parent(mofuRow: .init(columns: table.columns, values: Array(fields[offset..<next])))
      result.append(.init(row: row, children: try read(rows[start..<end], next)))
      start = end
    }
    return result
  }
}

extension MofuReference: MofuChildSet {
  private func children<C>(
    _ more: [Edge], read: @escaping @Sendable (ArraySlice<MofuRow>, Int) throws -> [C]
  ) -> MofuMany<Target, C> {
    let edge = Edge(target.name, to: source, left: key, right: column)
    return MofuMany(edges: [edge] + more) { rows, offset in
      // The linking field cannot be null on a match, even when nullable in the schema.
      if rows.first?.values[offset + column] == .null { return [] }
      return try read(rows, offset)
    }
  }

  public var many: MofuMany<Target, Row> {
    children([]) { rows, offset in
      try rows.map { item in
        let values = Array(item.values[offset...].prefix(source.columns.count))
        return try Row(mofuRow: .init(columns: source.columns, values: values))
      }
    }
  }

  /// Follow another reference on each child. Preserve both the junction
  /// and the state of the referenced row, even when it is not loaded.
  public func including<T, I>(_ link: MofuReference<Row, T, I>) -> MofuMany<Target, MofuJoined<Row, T, I>> {
    let edge = Edge(link.source.name, to: link.target, left: link.column, right: link.key)
    return children([edge]) { rows, offset in
      try rows.map { item in
        let child = MofuRow(columns: source.columns + link.target.columns, values: Array(item.values[offset...]))
        return try link.read(child, width: source.columns.count)
      }
    }
  }

  public func includingMany<C>(_ next: some MofuChildSet<Row, C>) -> MofuMany<Target, MofuFamily<Row, C>> {
    let path = next.many
    return children(path.edges) { rows, offset in
      try path.group(rows, table: source, offset: offset, key: offset + path.edges[0].left)
    }
  }
}

public struct MofuFamilies<Parent: MofuRecord, Child: Equatable & Sendable>: MofuRequest {
  let selection: MofuSelection<Parent>
  let path: MofuMany<Parent, Child>

  /// Rank the parent page before expanding its children. A single statement
  /// keeps all levels on the same snapshot and tracks every joined table.
  fileprivate func read(_ db: MofuReader, first: Bool) throws -> [MofuFamily<Parent, Child>] {
    var page = selection
    let root = page.table
    var rank = "_mofu_rank"
    while root.columns.contains(where: { $0.lowercased() == rank }) { rank += "_" }
    page.order += root.key.map { .init(sql: quoted($0) + " COLLATE BINARY") }
    let sorting = page.order.map(\.sql).joined(separator: ",")
    if !first && page.limit == nil { page.order = [] }
    let head = "SELECT row_number() OVER (ORDER BY \(sorting)) AS \(rank)," + root.fields + " FROM " + quoted(root.name)
    let (parents, args) = try page.select(db.scope, first: first, joined: head)
    var fields = ["p0.*"]
    var order = ["p0." + rank]
    var joins = ""
    var previous = root.name
    var columns = root.columns
    for (n, edge) in path.edges.enumerated() {
      guard edge.from == previous, edge.actor == root.actor,
        columns.indices.contains(edge.left), edge.columns.indices.contains(edge.right) else {
        throw MofuError.schema("Incompatible relation to \(edge.table). Regenerate your SDK.")
      }
      let a = "p\(n)."
      let b = "p\(n + 1)."
      joins += " LEFT JOIN " + quoted(edge.table) + " AS p\(n + 1) ON " + b + quoted(edge.columns[edge.right])
      joins += " COLLATE BINARY = " + a + quoted(columns[edge.left])
      if let actor = edge.actor { joins += " AND " + b + quoted(actor) + " COLLATE BINARY IS " + a + quoted(actor) }
      fields += edge.columns.map { b + quoted($0) }
      order += edge.keys.map { b + quoted($0) + " COLLATE BINARY" }
      columns = edge.columns
      previous = edge.table
    }
    let sql = "SELECT " + fields.joined(separator: ",") + " FROM (" + parents + ") AS p0" + joins
      + " ORDER BY " + order.joined(separator: ",")
    return try path.group(db.sql(sql, args)[...], table: root, offset: 1, key: 0)
  }

  public func fetch(_ db: MofuReader) throws -> [MofuFamily<Parent, Child>] { try read(db, first: false) }
  public func first() -> MofuFamilyFirst<Parent, Child> { .init(request: self) }
}

public struct MofuFamilyFirst<Parent: MofuRecord, Child: Equatable & Sendable>: MofuRequest {
  let request: MofuFamilies<Parent, Child>
  public func fetch(_ db: MofuReader) throws -> MofuFamily<Parent, Child>? { try request.read(db, first: true).first }
}

extension MofuSelection {
  public func includeMany<C>(_ path: some MofuChildSet<Row, C>) -> MofuFamilies<Row, C> {
    .init(selection: self, path: path.many)
  }
}

extension MofuRows {
  public func includeMany<C>(_ path: some MofuChildSet<Row, C>) -> MofuFamilyRows<Row, C> {
    .init(base: self, request: selection.includeMany(path))
  }
}

public struct MofuFamilyRows<Parent: MofuRecord, Child: Equatable & Sendable>: Sendable {
  let base: MofuRows<Parent>
  let request: MofuFamilies<Parent, Child>

  public func all() async throws -> [MofuFamily<Parent, Child>] { try await base.store.fetch(request, scope: base.scope) }
  public func first() async throws -> MofuFamily<Parent, Child>? { try await base.store.fetch(request.first(), scope: base.scope) }
  public func watch() -> AsyncThrowingStream<[MofuFamily<Parent, Child>], any Error> {
    base.store.watch(request, scope: base.scope)
  }
  public func watchFirst() -> AsyncThrowingStream<MofuFamily<Parent, Child>?, any Error> {
    base.store.watch(request.first(), scope: base.scope)
  }
}
