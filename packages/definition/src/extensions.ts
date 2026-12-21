/** The executable codec belongs in the named SDK modules. Only this
 * description crosses the schema boundary or enters a migration. */
export type ExtensionIR = {
  id: string
  version: number
  /** operations is a map of immutable id -> encoded operation. */
  storage: 'operations' | 'map' | 'set' | 'value'
  /** Each SDK supplies the same type in its own module. */
  type: string
  typescript: string
  swift: string
  kotlin: string
  artifact: string
  rust: string
  /** Collections with a zero-argument initializer can start empty. */
  empty?: boolean
  /** Index on tuple elements of a JSON value, in the specified order. */
  tupleIndex?: number[]
  /** The extension requires an independent life, never a cascading delete. */
  root?: boolean
}

export type ExtensionWrite = {
  identity: string
  /** Verified by the application, never taken from a database or a hello. */
  installation?: string
  table: string
  column: string
  before: string | null
  after: string | null
  change: 'insert' | 'update' | 'delete'
}

/** Implement this interface on the static side of the exported class.
 * validate throws for a transition the actor must reject. */
export interface ExtensionCodec<T> {
  encode(value: T): string
  decode(text: string): T
  validate(change: ExtensionWrite): void
}

export function validateExtension(e: ExtensionIR) {
  const identifier = /^[A-Za-z][A-Za-z0-9_]*$/
  if (!/^[a-z][a-z0-9.-]{0,95}$/.test(e.id) || !Number.isSafeInteger(e.version) || e.version < 1)
    throw new Error('An extension needs a stable id and positive format version')
  if (!['operations', 'map', 'set', 'value'].includes(e.storage) || (e.empty && e.storage === 'value'))
    throw new Error('Invalid extension storage for ' + e.id)
  if (!/^[a-z0-9.-]+:[a-z0-9-]+$/.test(e.artifact)) throw new Error('Invalid Maven coordinate for ' + e.id)
  if (
    !/^[A-Z][A-Za-z0-9_]*$/.test(e.type) ||
    !identifier.test(e.swift) ||
    !/^(@[a-z][a-z0-9_-]*\/)?[a-z][a-z0-9_-]*$/.test(e.typescript) ||
    !/^[a-z][a-z0-9_-]*$/.test(e.rust) ||
    !e.kotlin.split('.').every((part) => identifier.test(part))
  )
    throw new Error('Invalid SDK module or class for ' + e.id)
  if (
    e.tupleIndex &&
    (e.storage !== 'value' || !e.tupleIndex.length || !e.tupleIndex.every((i) => Number.isSafeInteger(i) && i >= 0))
  )
    throw new Error('A tuple index needs array positions in a JSON value')
  for (const flag of [e.empty, e.root])
    if (flag !== undefined && typeof flag !== 'boolean') throw new Error('Expected a boolean in ' + e.id)
}

export const extensionFormat = (e: ExtensionIR) => 'mofu/' + e.storage + '/' + e.id + '@' + e.version

/** Reject unserializable data instead of silently dropping a callback or
 * rewriting NaN as null. Do not invoke getters or toJSON during validation. */
export function portableData(value: unknown, path = 'schema', seen = new Set<object>()) {
  if (typeof value === 'string' && !value.isWellFormed()) throw new Error(path + ' must contain valid Unicode')
  if (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'boolean' ||
    (typeof value === 'number' && Number.isFinite(value))
  )
    return
  if (
    !value ||
    typeof value !== 'object' ||
    seen.has(value) ||
    (!Array.isArray(value) && Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)
  )
    throw new Error(path + ' must be plain JSON data. Put executable logic in SDK modules or the Worker.')
  seen.add(value)
  const keys = Reflect.ownKeys(value)
  if (Array.isArray(value) && (keys.length !== value.length + 1 || keys.at(-1) !== 'length'))
    throw new Error(path + ' must be a dense JSON array without extra fields')
  for (const key of keys) {
    if (Array.isArray(value) && key === 'length') continue
    const property = Object.getOwnPropertyDescriptor(value, key)!
    if (typeof key !== 'string' || !property.enumerable || !('value' in property))
      throw new Error(path + ' must contain only JSON fields')
    if (!key.isWellFormed()) throw new Error(path + ' field names must contain valid Unicode')
    portableData(property.value, path + '.' + key, seen)
  }
  seen.delete(value)
}
