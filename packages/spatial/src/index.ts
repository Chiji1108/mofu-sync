import { defineExtension, type ExtensionWrite } from '@mofu-sync/definition/schema'
import type { Column } from '@mofu-sync/orm/table'

export const point = defineExtension({
  id: 'mofu.spatial.point',
  version: 1,
  storage: 'value',
  type: 'GeoPoint',
  tupleIndex: [1, 0],
  typescript: '@mofu-sync/spatial',
  swift: 'MofuSpatial',
  kotlin: 'dev.mofusync.spatial',
  artifact: 'dev.mofusync:mofu-spatial',
  rust: 'mofu-spatial',
})

export type Bounds = { south: number; north: number; west: number; east: number }
export type GeoJSONPoint = { type: 'Point'; coordinates: readonly [longitude: number, latitude: number] }
const radius = 6371008.8
const rad = Math.PI / 180
function coordinate(n: number, max: number) {
  if (!Number.isFinite(n) || Math.abs(n) > max) throw new RangeError('Coordinate outside [-' + max + ', ' + max + ']')
  return n
}

/** WGS84 coordinates in degrees. Spherical distances in metres.
 * Persist the unit vector so exact radius queries need only arithmetic,
 * even when SQLite has neither trigonometry functions nor R*Tree. */
export class GeoPoint {
  readonly latitude: number
  readonly longitude: number
  constructor(latitude: number, longitude: number) {
    this.latitude = coordinate(latitude, 90)
    this.longitude = coordinate(longitude, 180)
    Object.freeze(this)
  }
  static fromGeoJSON(point: GeoJSONPoint) {
    if (point.type !== 'Point' || point.coordinates.length !== 2) throw new TypeError('Expected a two-dimensional GeoJSON point')
    return new GeoPoint(point.coordinates[1], point.coordinates[0])
  }
  get geoJSON(): GeoJSONPoint {
    return { type: 'Point', coordinates: [this.longitude, this.latitude] }
  }
  get vector(): [number, number, number] {
    const lat = this.latitude * rad,
      lon = this.longitude * rad
    return [Math.cos(lat) * Math.cos(lon), Math.cos(lat) * Math.sin(lon), Math.sin(lat)]
  }
  distanceTo(other: GeoPoint) {
    const [x, y, z] = this.vector,
      [a, b, c] = other.vector
    return 2 * radius * Math.asin(Math.min(1, Math.hypot(x - a, y - b, z - c) / 2))
  }
  static encode(value: GeoPoint) {
    if (!(value instanceof GeoPoint)) throw new TypeError('Expected a GeoPoint')
    return JSON.stringify([value.longitude, value.latitude, ...value.vector])
  }
  static decode(text: string) {
    const raw: unknown = JSON.parse(text)
    if (!Array.isArray(raw) || raw.length !== 5 || !raw.every(Number.isFinite)) throw new TypeError('Invalid geographic point')
    const point = new GeoPoint(raw[1], raw[0])
    if (point.vector.some((n, i) => Math.abs(n - raw[i + 2]) > 1e-12)) throw new TypeError('Coordinates and index disagree')
    return point
  }
  static validate({ after }: ExtensionWrite) {
    if (after !== null) GeoPoint.decode(after)
  }
}

const term = (name: string, i: number) => `json_extract("${name.replaceAll('"', '""')}", '$[${i}]')`
/** West > east selects the two sides of the antimeridian. */
export function within<R, T extends GeoPoint | null>(column: Column<R, T>, box: Bounds) {
  const { south, north, west, east } = box
  if (coordinate(south, 90) > coordinate(north, 90)) throw new RangeError('South cannot exceed north')
  coordinate(west, 180)
  coordinate(east, 180)
  const lat = term(column.field.name, 1),
    lon = term(column.field.name, 0)
  return column.predicate(`${lat} BETWEEN ? AND ? AND (${lon} >= ? ${west > east ? 'OR' : 'AND'} ${lon} <= ?)`, [
    south,
    north,
    west,
    east,
  ])
}

/** Use the latitude index first, then compare squared chord lengths.
 * Great-circle distance increases monotonically with chord length. */
export function near<R, T extends GeoPoint | null>(column: Column<R, T>, center: GeoPoint, metres: number) {
  if (!Number.isFinite(metres) || metres < 0) throw new RangeError('Expected a finite nonnegative distance')
  const angle = Math.min(Math.PI, metres / radius)
  const latitude = term(column.field.name, 1)
  const squared = [2, 3, 4]
    .map((i) => {
      const coord = term(column.field.name, i)
      return `(${coord} - ?) * (${coord} - ?)`
    })
    .join(' + ')
  const arc = angle / rad + 1e-12
  return column.predicate(`${latitude} BETWEEN ? AND ? AND ${squared} <= ?`, [
    center.latitude - arc,
    center.latitude + arc,
    ...center.vector.flatMap((v) => [v, v]),
    (2 * Math.sin(angle / 2) + 2e-12) ** 2,
  ])
}
