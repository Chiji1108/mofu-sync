import { DatabaseSync } from 'node:sqlite'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { GeoPoint, near, point, within } from '../src/index.ts'
import { defineTable } from '@mofu-sync/orm'
import { schema, table, text } from '@mofu-sync/definition/schema'

test('geographic search uses the generated expression and crosses the date line', () => {
  const store = new DatabaseSync(':memory:')
  try {
    const model = schema({ places: table({ id: text(), p: point({ nullable: true }) }, { key: 'id' }) })
    const places = defineTable<{ id: string; p: GeoPoint | null }, 'p', 'places'>(
      { schema: model, definitions: [], migrations: [] },
      'places',
      { p: GeoPoint },
    )
    store.exec("CREATE TABLE places(id TEXT, p TEXT); CREATE INDEX lat ON places(json_extract(p,'$[1]'),json_extract(p,'$[0]'))")
    const a = new GeoPoint(0, 179.99),
      b = new GeoPoint(0, -179.99)
    for (const [i, p] of [a, b, new GeoPoint(0, 90), new GeoPoint(90, 0)].entries())
      store.prepare('INSERT INTO places VALUES(?,?)').run(String(i), GeoPoint.encode(p))
    const lookup = (expr: ReturnType<typeof near>) => {
      const { sql, args } = expr.on('places')
      const query = 'SELECT id FROM places WHERE ' + sql + ' ORDER BY id'
      assert.match(JSON.stringify(store.prepare('EXPLAIN QUERY PLAN ' + query).all(...args)), /SEARCH places USING .*INDEX lat/)
      return store
        .prepare(query)
        .all(...args)
        .map((r) => r.id)
    }
    assert.ok(Math.abs(a.distanceTo(b) - 2223.9) < 0.02)
    assert.deepEqual(lookup(near(places.c.p, a, 2300)), ['0', '1'])
    assert.deepEqual(lookup(near(places.c.p, a, 2200)), ['0'])
    assert.deepEqual(lookup(within(places.c.p, { south: -1, north: 1, west: 179, east: -179 })), ['0', '1'])
    assert.deepEqual(lookup(near(places.c.p, new GeoPoint(90, -160), 0)), ['3'])
    assert.deepEqual(GeoPoint.fromGeoJSON(a.geoJSON), a)
    assert.throws(() => new GeoPoint(NaN, 0))
    assert.throws(() => GeoPoint.decode('[90,0,0,0,1]'))
  } finally {
    store.close()
  }
})
