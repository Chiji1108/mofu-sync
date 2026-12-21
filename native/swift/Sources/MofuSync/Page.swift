import Foundation

/// Coverage of a partition as of the last successful exchange. No network
/// request runs as a side effect of reading this value.
public enum MofuCoverage: Sendable, Equatable {
  case notLoaded
  case partial
  case complete
}

public struct MofuPage<Row: MofuRecord>: Equatable, Sendable {
  public let rows: [Row]
  public let hasMoreLocal: Bool
  public let ranges: [HeldRange]

  public var coverage: MofuCoverage {
    if ranges.isEmpty { return .notLoaded }
    if ranges.count == 1 && !ranges[0].hasOlder && !ranges[0].hasNewer { return .complete }
    return .partial
  }

  public static var empty: Self { .init(rows: [], hasMoreLocal: false, ranges: []) }
}

/// A growing local window. Increase size to reveal more held rows. When
/// coverage is partial, ask the corresponding Partition for another range.
public struct MofuPageRequest<Row: MofuRecord>: MofuRequest {
  let selection: MofuSelection<Row>
  let size: Int
  let partition: SQLValue

  public func fetch(_ db: MofuReader) throws -> MofuPage<Row> {
    let table = selection.table
    guard let scope = db.scope else { throw MofuError.value("Use an actor scope for a page.") }
    try scope.validate(table)
    guard size > 0 && size < Int.max, selection.limit == nil else {
      throw MofuError.value("Choose a positive page size and remove the separate limit.")
    }
    let spec = try db.sql(
      "SELECT spec FROM mofu_schema WHERE name=? AND actor=?", [.text(table.name), .text(scope.kind.name)]
    )
    guard let column = spec.first?["spec"].string else { throw MofuError.schema("Unknown partition table.") }
    let definition = try JSONValue(column)
    let field = definition["partitionBy"].string
    guard field != nil || definition["paged"] == .boolean(true), (field == nil) == (partition == .null) else {
      throw MofuError.value("Check the partition key for " + table.name)
    }
    var query = selection
    if let field { query = query.where(.init(sql: quoted(field) + " COLLATE BINARY IS ?", bound: [partition])) }
    if query.order.isEmpty { query.order.append(table.byArrival(newestFirst: true)) }
    for key in table.key { query.order.append(.init(sql: quoted(key) + " ASC")) }
    let values = try db.all(query.limit(size + 1))
    let args: [SQLValue] = [.text(scope.kind.name + "/" + scope.id), .text(table.name), try partition.keyValue.parameter()]
    let sql = try Scripts.shared.get()["range"][0]
    let ranges =
      try db.sql(sql, args).first.map { row in
        try JSONValue(String.read(row["message"])).list.map { range in
          HeldRange(after: try range.list[0].number(), through: range.list[1].int)
        }
      } ?? []
    return MofuPage(rows: Array(values.prefix(size)), hasMoreLocal: values.count > size, ranges: ranges)
  }
}

extension MofuSelection {
  public func page(size: Int, partition: SQLValue = .null) -> MofuPageRequest<Row> {
    MofuPageRequest(selection: self, size: size, partition: partition)
  }
}
