import Foundation
import MofuSync

private let radius = 6_371_008.8
private let rad = Double.pi / 180
private func check(_ latitude: Double, _ longitude: Double) throws {
  guard abs(latitude) <= 90, abs(longitude) <= 180 else { throw MofuError.value("Coordinates outside the globe.") }
}

public struct GeoPoint: MofuValue, Equatable {
  public let latitude: Double
  public let longitude: Double
  public init(latitude: Double, longitude: Double) throws {
    try check(latitude, longitude)
    self.latitude = latitude
    self.longitude = longitude
  }
  private var vector: [Double] {
    let lat = latitude * rad
    let lon = longitude * rad
    return [cos(lat) * cos(lon), cos(lat) * sin(lon), sin(lat)]
  }
  public func distance(to other: Self) -> Double {
    let squares = zip(vector, other.vector).reduce(0.0) { $0 + pow($1.0 - $1.1, 2) }
    return 2 * radius * asin(min(1, sqrt(squares) / 2))
  }
  public static func read(_ value: SQLValue) throws -> Self {
    let p = try JSONDecoder().decode([Double].self, from: Data(String.read(value).utf8))
    guard p.count == 5 else { throw MofuError.value("Invalid point.") }
    let point = try Self(latitude: p[1], longitude: p[0])
    guard zip(point.vector, p.dropFirst(2)).allSatisfy({ abs($0 - $1) <= 1e-12 }) else {
      throw MofuError.value("Invalid point projection.")
    }
    return point
  }
  public func sqlValue() throws -> SQLValue {
    let bytes = try JSONEncoder().encode([longitude, latitude] + vector)
    return .text(String(decoding: bytes, as: UTF8.self))
  }

  fileprivate func near<R: MofuRecord, V: MofuValue>(_ column: MofuColumn<R, V>, _ metres: Double) throws -> MofuFilter<R> {
    guard metres.isFinite, metres >= 0 else { throw MofuError.value("Expected a finite nonnegative radius.") }
    let angle = min(Double.pi, metres / radius)
    let arc = angle / rad + 1e-12
    let squared = (2...4).map { i in
      let c = term(column.name, i)
      return "(\(c) - ?) * (\(c) - ?)"
    }.joined(separator: " + ")
    let values = [latitude - arc, latitude + arc] + vector.flatMap { [$0, $0] } + [pow(2 * sin(angle / 2) + 2e-12, 2)]
    return column.predicate(term(column.name, 1) + " BETWEEN ? AND ? AND " + squared + " <= ?", values)
  }
}

private func term(_ name: String, _ i: Int) -> String {
  let escaped = name.replacingOccurrences(of: "\"", with: "\"\"")
  return "json_extract(\"\(escaped)\", '$[\(i)]')"
}

public struct GeoBounds: Sendable, Equatable {
  public let south: Double, north: Double, west: Double, east: Double
  public init(south: Double, north: Double, west: Double, east: Double) throws {
    try check(south, west)
    try check(north, east)
    guard south <= north else { throw MofuError.value("South cannot exceed north.") }
    self.south = south
    self.north = north
    self.west = west
    self.east = east
  }
  fileprivate func contains<R: MofuRecord, V: MofuValue>(_ column: MofuColumn<R, V>) -> MofuFilter<R> {
    let lat = term(column.name, 1)
    let lon = term(column.name, 0)
    let op = west > east ? "OR" : "AND"
    return column.predicate("\(lat) BETWEEN ? AND ? AND (\(lon) >= ? \(op) \(lon) <= ?)", [south, north, west, east])
  }
}

extension MofuColumn where Value == GeoPoint {
  public func near(_ point: GeoPoint, metres: Double) throws -> MofuFilter<Row> { try point.near(self, metres) }
  public func within(_ bounds: GeoBounds) -> MofuFilter<Row> { bounds.contains(self) }
}
extension MofuColumn where Value == GeoPoint? {
  public func near(_ point: GeoPoint, metres: Double) throws -> MofuFilter<Row> { try point.near(self, metres) }
  public func within(_ bounds: GeoBounds) -> MofuFilter<Row> { bounds.contains(self) }
}
