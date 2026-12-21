import type { Session, Snapshot } from './index.ts'
import { iterable, type Watch, type SnapshotSource } from './values.ts'
import type { SQLValue } from './table.ts'

// Only generated, already scoped statements can access the underlying session.
export const querySession = Symbol()

type Rows = Record<string, unknown>[]
type Statement = { sql: string; args: SQLValue[] }
type Source = SnapshotSource<Rows>

// Own the parameters for the lifetime of a subscription. Buffer.slice can
// alias the caller's memory. JSON alone also conflates NaN and null.
function parameters(values: SQLValue[]) {
  const args = values.map(value => {
    if (value === null || typeof value === 'string') return value
    if (typeof value === 'number' && Number.isFinite(value)) return value
    if (value instanceof Uint8Array) return new Uint8Array(value)
    throw new TypeError('Expected a SQLite value in the query parameters')
  })
  const key = args.map(value =>
    value instanceof Uint8Array ? ['blob', 'toHex' in value && typeof value.toHex === 'function' ? value.toHex() : value.join(',')] : Object.is(value, -0) ? ['-0'] : value,
  )
  return { args, key }
}

/** Per open store. Only a subscription adds an entry. A render that never
 * commits, a server render or typing into a search box leaves no idle cache. */
export class ActiveReads {
  private readonly active = new Map<string, Source>()

  watch(db: Session, tables: string[], statement: Statement): Source {
    const { args, key } = parameters(statement.args)
    const id = JSON.stringify([tables, statement.sql, key])
    const active = this.active
    const existing = active.get(id)
    if (existing) return existing
    const local = db.observe(tables, extra => db.query(tables, statement.sql, args, extra), () => active.delete(id))
    // Several components can render the same query before any subscribes.
    // Resolve the winning observer again on subscribe and on every read.
    const source: Source = {
      get current() {
        const other = active.get(id)
        return other && other !== source ? other.current : local.current
      },
      subscribe(changed, closed) {
        const other = active.get(id)
        if (other && other !== source) return other.subscribe(changed, closed)
        const stop = local.subscribe(changed, closed)
        active.set(id, source)
        return stop
      },
    }
    return source
  }
}

type Decoder<T> = { read(row: Record<string, unknown>): T }

// The cache lives exactly as long as the raw result. A generated table or
// reference determines its row type. Projections get their own decoder so
// equal SQL with different field aliases or JS mappings stays independent.
const decoded = new WeakMap<Rows, WeakMap<object, Snapshot<unknown>>>()
const projections = new WeakMap<Rows, Map<string, Snapshot<unknown>>>()

export function project<T>(source: Source, decoder: (rows: Rows) => T, identity: object | string = decoder): Watch<T> {
  return iterable<T>({
    subscribe: source.subscribe,
    get current() {
      const state = source.current
      if (state.state !== 'ready') return state
      let cache = decoded.get(state.value)
      if (!cache) decoded.set(state.value, (cache = new WeakMap()))
      let layouts = projections.get(state.value)
      if (typeof identity === 'string' && !layouts) projections.set(state.value, (layouts = new Map()))
      const saved = typeof identity === 'string' ? layouts!.get(identity) : cache.get(identity)
      if (saved) return saved as Snapshot<T>
      let result: Snapshot<T>
      try {
        result = { state: 'ready', value: decoder(state.value) }
      } catch (error) {
        result = { state: 'error', error }
      }
      if (typeof identity === 'string') layouts!.set(identity, result)
      else cache.set(identity, result)
      return result
    },
  })
}

export function rows<T>(source: Source, decoder: Decoder<T>, identity: object = decoder) {
  return project(source, values => values.map(row => decoder.read(row)), identity)
}

// limit(1).watch() and watchFirst() can share raw rows. Their decoded
// snapshots have different shapes. Keep both stable across inline renders.
const single = new WeakMap<object, object>()
export function first<T>(source: Source, decoder: Decoder<T>, identity?: object) {
  let key = identity ?? single.get(decoder)
  if (!key) single.set(decoder, (key = {}))
  return project(source, values => values.length ? decoder.read(values[0]!) : undefined, key)
}
export const total = (rows: Rows) => Number(rows[0]!.n)
