// The line a package for a document format (`@mofu-sync/yjs`) is built against, on the server and on a device alike.

/**
 * A column whose changes merge instead of conflicting. What a device
 * sends is what it added, and the server merges that into what it holds.
 * A counter is the simplest of these: merging is adding. The column is a blob, and a format is of its bytes.
 */
export type Merged = {
  /** The format's name, as a sync definition says it: the same on every platform. */
  format: string
  /**
   * What is held with what arrives. The order in which things arrive must
   * not matter, nor must the same thing arriving twice. It throws on bytes that are not of the format.
   */
  merge(held: Uint8Array, arriving: Uint8Array): Uint8Array
  /** What `current` has that `confirmed` has not. Left out, the whole is sent. */
  diff?(current: Uint8Array, confirmed: Uint8Array): Uint8Array
}

/**
 * A merge format as a column strategy: what `yjs()` gives. A sync
 * definition takes it for a column (`columnStrategies: { notes: yjs() }`), and a
 * client is given it as the library for the format.
 */
export type Payload = Merged & { readonly representation: 'payload' }

/** A column strategy from a format of the app's own. Each client must be given the same format. */
export const custom = (format: Merged): Payload => ({ ...format, representation: 'payload' })

type Base64 = { toBase64(): string }
/** Bytes as they are said in JSON. Every runtime Mofu is for has these. */
export const toBase64 = (bytes: Uint8Array | ArrayBuffer): string => ((bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)) as unknown as Base64).toBase64()
export const fromBase64 = (text: string): Uint8Array => (Uint8Array as unknown as { fromBase64(text: string): Uint8Array }).fromBase64(text)

/**
 * Two documents as base64, merged. Null is no document: with it the other stands. One that is the first is merged with itself, so
 * that bytes the format cannot read are never held.
 */
export function merged(format: Merged, held: string | null, arriving: string | null): string | null {
  if (arriving === null) return held
  const bytes = fromBase64(arriving)
  return toBase64(format.merge(held === null ? bytes : fromBase64(held), bytes))
}

/** An element of a set: a text or a number. Two are one where they are the same value of the same kind. */
export type Element = string | number
/** The elements of a set, from the JSON array a text column holds: none where it is no such array, or names one twice. */
export function elementsOf(text: unknown): Element[] | undefined {
  if (typeof text !== 'string') return
  try {
    const all: unknown = JSON.parse(text)
    const set = Array.isArray(all) && all.every((x) => typeof x === 'string' || (typeof x === 'number' && Number.isFinite(x))) && new Set(all).size === all.length
    return set ? (all as Element[]) : undefined
  } catch {}
}
/** A set after a write of it: what was put in is in, after what it held, and what was taken out is out. The same text, where nothing changed. */
export function elements(held: string, added: readonly Element[], removed: readonly Element[]): string {
  const was = elementsOf(held) ?? []
  const now = [...new Set([...was, ...added])].filter((x) => !removed.includes(x))
  return now.length === was.length && now.every((x, i) => x === was[i]) ? held : JSON.stringify(now)
}

/** What a key of a map holds: a text, a number, true, false or null. Two are one where they are the same value of the same kind. */
export type Scalar = string | number | boolean | null
export const isScalar = (x: unknown): x is Scalar => x === null || typeof x === 'string' || typeof x === 'boolean' || (typeof x === 'number' && Number.isFinite(x))
/** The entries of a map, from the JSON object a text column holds: none where it is no such object, or a key holds a list or an object. */
export function entriesOf(text: unknown): Map<string, Scalar> | undefined {
  if (typeof text !== 'string') return
  try {
    const all: unknown = JSON.parse(text)
    if (all === null || typeof all !== 'object' || Array.isArray(all)) return
    const entries = Object.entries(all)
    return entries.every(([, v]) => isScalar(v)) ? new Map(entries as [string, Scalar][]) : undefined
  } catch {}
}
/**
 * A map after a write of it: what was set is set, after what it held, and what was removed is out. The same text, where nothing
 * changed: the order of the keys says nothing.
 */
export function entries(held: string, set: Readonly<Record<string, Scalar>>, removed: readonly string[]): string {
  const now = entriesOf(held) ?? new Map<string, Scalar>()
  let changed = false
  for (const [k, v] of Object.entries(set)) if (!now.has(k) || now.get(k) !== v) now.set(k, v), (changed = true)
  for (const k of removed) changed = now.delete(k) || changed
  // Made with its own properties, whatever a key is called.
  return changed ? JSON.stringify(Object.fromEntries(now)) : held
}
/** What a map written whole sets and removes of the one before it. */
export function entriesWritten(was: ReadonlyMap<string, Scalar>, now: ReadonlyMap<string, Scalar>): { set: Record<string, Scalar>; removed: string[] } {
  return { set: Object.fromEntries([...now].filter(([k, v]) => !was.has(k) || was.get(k) !== v)), removed: [...was.keys()].filter((k) => !now.has(k)) }
}
