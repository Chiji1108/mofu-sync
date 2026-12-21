/** Compare immutable query results without serializing them. Request
 * callbacks can return dates, maps, blobs, undefined, bigints or cycles.
 * Preserve iteration order for collections used to render lists. */
export function equalResult(a: unknown, b: unknown, seen = new WeakMap<object, object>()): boolean {
  if (Object.is(a, b)) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false
  const proto = Object.getPrototypeOf(a)
  if (proto !== Object.getPrototypeOf(b)) return false
  if (seen.has(a)) return seen.get(a) === b
  seen.set(a, b)
  if (a instanceof Date && b instanceof Date) return Object.is(a.getTime(), b.getTime())
  if (ArrayBuffer.isView(a) && ArrayBuffer.isView(b)) {
    const left = new Uint8Array(a.buffer, a.byteOffset, a.byteLength)
    const right = new Uint8Array(b.buffer, b.byteOffset, b.byteLength)
    if (left.length !== right.length) return false
    for (let i = 0; i < left.length; i++) if (left[i] !== right[i]) return false
    return true
  }
  if (a instanceof ArrayBuffer && b instanceof ArrayBuffer) return equalResult(new Uint8Array(a), new Uint8Array(b), seen)
  if ((a instanceof Map && b instanceof Map) || (a instanceof Set && b instanceof Set)) {
    if (a.size !== b.size) return false
    const other = b.values()
    const keys = b.keys()
    for (const [k, v] of a.entries()) {
      if (!equalResult(k, keys.next().value, seen) || !equalResult(v, other.next().value, seen)) return false
    }
    return true
  }
  if (Array.isArray(a) && a.length !== (b as unknown[]).length) return false
  const keys = Object.keys(a)
  // Opaque objects with no enumerable state may carry native or private data.
  if (!keys.length && proto !== null && proto !== Object.prototype && !Array.isArray(a)) return false
  return (
    keys.length === Object.keys(b).length &&
    keys.every(
      (key) => Object.hasOwn(b, key) && equalResult((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key], seen),
    )
  )
}
