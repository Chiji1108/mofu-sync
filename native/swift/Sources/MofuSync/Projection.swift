/// A column or aggregate of one record type. Values use the same codecs as
/// full rows and generated SQL, including domain types and nullable fields.
public protocol MofuSelectable<Source, Output>: Sendable {
  associatedtype Source: MofuRecord
  associatedtype Output: MofuValue & Equatable
  var expression: MofuExpression<Source, Output> { get }
}

private struct Field: Hashable, Sendable {
  let sql: String
  let column: String?
}

public struct MofuExpression<Source: MofuRecord, Output: MofuValue & Equatable>: MofuSelectable {
  fileprivate let field: Field
  public var expression: Self { self }
  public var asc: MofuOrder<Source> { .init(sql: field.sql + " ASC") }
  public var desc: MofuOrder<Source> { .init(sql: field.sql + " DESC") }

  fileprivate init(_ sql: String, column: String? = nil) {
    field = Field(sql: sql, column: column)
  }
}

extension MofuColumn: MofuSelectable where Value: Equatable {
  public var expression: MofuExpression<Row, Value> { .init(quoted(name), column: name) }
}

public func countRows<Row: MofuRecord>() -> MofuExpression<Row, Int64> { .init("COUNT(*)") }

extension MofuColumn {
  public func count() -> MofuExpression<Row, Int64> { .init("COUNT(" + quoted(name) + ")") }
  public func countDistinct() -> MofuExpression<Row, Int64> { .init("COUNT(DISTINCT " + quoted(name) + ")") }

  public func sum() -> MofuExpression<Row, Value?> where Value: Numeric {
    .init("SUM(" + quoted(name) + ")")
  }
  public func sum<N: MofuValue & Numeric>() -> MofuExpression<Row, N?> where Value == N? {
    .init("SUM(" + quoted(name) + ")")
  }
  public func avg() -> MofuExpression<Row, Double?> where Value: Numeric {
    .init("AVG(" + quoted(name) + ")")
  }
  public func avg<N: MofuValue & Numeric>() -> MofuExpression<Row, Double?> where Value == N? {
    .init("AVG(" + quoted(name) + ")")
  }
  public func min() -> MofuExpression<Row, Value?> where Value: Comparable {
    .init("MIN(" + quoted(name) + ")")
  }
  public func min<V: MofuValue & Comparable>() -> MofuExpression<Row, V?> where Value == V? {
    .init("MIN(" + quoted(name) + ")")
  }
  public func max() -> MofuExpression<Row, Value?> where Value: Comparable {
    .init("MAX(" + quoted(name) + ")")
  }
  public func max<V: MofuValue & Comparable>() -> MofuExpression<Row, V?> where Value == V? {
    .init("MAX(" + quoted(name) + ")")
  }
}

public struct MofuPair<A: Equatable & Sendable, B: Equatable & Sendable>: Equatable, Sendable {
  public let first: A
  public let second: B
}

public struct MofuTriple<A: Equatable & Sendable, B: Equatable & Sendable, C: Equatable & Sendable>: Equatable, Sendable {
  public let first: A
  public let second: B
  public let third: C
}

/// A value-type request suitable for MofuReader, SwiftUI and live observation.
/// The private constructors determine the decoder from the result type alone.
public struct MofuProjection<Row: MofuRecord, Element: Equatable & Sendable>: MofuRequest {
  fileprivate var selection: MofuSelection<Row>
  fileprivate let fields: [Field]
  fileprivate var groups: [String] = []
  fileprivate let decode: @Sendable (MofuRow) throws -> Element

  public static func == (lhs: Self, rhs: Self) -> Bool {
    lhs.selection == rhs.selection && lhs.fields == rhs.fields && lhs.groups == rhs.groups
  }
  public func hash(into hasher: inout Hasher) {
    hasher.combine(selection)
    hasher.combine(fields)
    hasher.combine(groups)
  }

  public func groupBy(_ column: MofuColumn<Row, some MofuValue>) -> Self {
    var copy = self
    copy.groups.append(column.name)
    return copy
  }
  public func orderBy(_ order: MofuOrder<Row>...) -> Self {
    var copy = self
    copy.selection = selection.ordered(order)
    return copy
  }
  public func limit(_ count: Int, offset: Int = 0) -> Self {
    var copy = self
    copy.selection = selection.limit(count, offset: offset)
    return copy
  }
  public func first() -> MofuProjectionFirst<Row, Element> { .init(request: self) }

  fileprivate func statement(_ scope: ScopeKey?, first: Bool = false) throws -> (String, [SQLValue]) {
    let columns = fields.compactMap(\.column)
    if !groups.isEmpty || columns.count != fields.count,
      let name = columns.first(where: { !groups.contains($0) })
    {
      throw MofuError.value("Include \(name) in groupBy or aggregate it.")
    }
    let head = "SELECT " + fields.map(\.sql).joined(separator: ",") + " FROM " + quoted(selection.table.name)
    return try selection.select(scope, first: first, joined: head, groups: groups)
  }
  public func fetch(_ db: MofuReader) throws -> [Element] {
    let (sql, values) = try statement(db.scope)
    return try db.sql(sql, values).map(decode)
  }
}

public struct MofuProjectionFirst<Row: MofuRecord, Element: Equatable & Sendable>: MofuRequest {
  fileprivate let request: MofuProjection<Row, Element>
  public func fetch(_ db: MofuReader) throws -> Element? {
    let (sql, values) = try request.statement(db.scope, first: true)
    return try db.sql(sql, values).first.map(request.decode)
  }
}

extension MofuSelection {
  public func select<A: MofuSelectable>(_ a: A) -> MofuProjection<Row, A.Output> where A.Source == Row {
    .init(selection: self, fields: [a.expression.field]) { try $0.decode(0) }
  }
  public func select<A: MofuSelectable, B: MofuSelectable>(_ a: A, _ b: B)
    -> MofuProjection<Row, MofuPair<A.Output, B.Output>> where A.Source == Row, B.Source == Row
  {
    .init(selection: self, fields: [a.expression.field, b.expression.field]) {
      try MofuPair(first: $0.decode(0), second: $0.decode(1))
    }
  }
  public func select<A: MofuSelectable, B: MofuSelectable, C: MofuSelectable>(_ a: A, _ b: B, _ c: C)
    -> MofuProjection<Row, MofuTriple<A.Output, B.Output, C.Output>>
  where A.Source == Row, B.Source == Row, C.Source == Row {
    .init(selection: self, fields: [a.expression.field, b.expression.field, c.expression.field]) {
      try MofuTriple(first: $0.decode(0), second: $0.decode(1), third: $0.decode(2))
    }
  }
}

public struct MofuProjectedRows<Row: MofuRecord, Element: Equatable & Sendable>: Sendable {
  fileprivate let source: MofuRows<Row>
  public private(set) var request: MofuProjection<Row, Element>
  public func groupBy(_ column: MofuColumn<Row, some MofuValue>) -> Self {
    .init(source: source, request: request.groupBy(column))
  }
  public func orderBy(_ order: MofuOrder<Row>...) -> Self {
    var copy = self
    copy.request.selection = copy.request.selection.ordered(order)
    return copy
  }
  public func limit(_ n: Int, offset: Int = 0) -> Self {
    .init(source: source, request: request.limit(n, offset: offset))
  }
  public func all() async throws -> [Element] { try await source.store.fetch(request, scope: source.scope) }
  public func first() async throws -> Element? { try await source.store.fetch(request.first(), scope: source.scope) }
  public func watch() -> AsyncThrowingStream<[Element], any Error> { source.store.watch(request, scope: source.scope) }
  public func watchFirst() -> AsyncThrowingStream<Element?, any Error> {
    source.store.watch(request.first(), scope: source.scope)
  }
}

extension MofuRows {
  public func select<A: MofuSelectable>(_ a: A) -> MofuProjectedRows<Row, A.Output> where A.Source == Row {
    .init(source: self, request: selection.select(a))
  }
  public func select<A: MofuSelectable, B: MofuSelectable>(_ a: A, _ b: B)
    -> MofuProjectedRows<Row, MofuPair<A.Output, B.Output>> where A.Source == Row, B.Source == Row
  {
    .init(source: self, request: selection.select(a, b))
  }
  public func select<A: MofuSelectable, B: MofuSelectable, C: MofuSelectable>(_ a: A, _ b: B, _ c: C)
    -> MofuProjectedRows<Row, MofuTriple<A.Output, B.Output, C.Output>>
  where A.Source == Row, B.Source == Row, C.Source == Row {
    .init(source: self, request: selection.select(a, b, c))
  }
}

extension MofuTransaction {
  public func all<R, T>(_ query: MofuProjectedRows<R, T>) throws -> [T] {
    let (text, args) = try query.request.statement(validated(query.source).scope)
    return try sql(text, args).map(query.request.decode)
  }
}
