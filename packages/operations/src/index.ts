// Shared by the sequence extensions. A clock followed by 16 random bytes
// totally orders concurrent edits. References always point backwards.
export type Log = Readonly<Record<string, string>>
export function check(ok: unknown): asserts ok {
  if (!ok) throw new TypeError('Invalid collaboration operation')
}

export function decode(text: string): Log {
  const raw: unknown = JSON.parse(text)
  check(raw && typeof raw === 'object' && !Array.isArray(raw) && Object.values(raw).every((v) => typeof v === 'string'))
  return Object.freeze(raw as Log)
}
export function union(left: Log, right: Log): Log {
  for (const [k, v] of Object.entries(right)) check(!(k in left) || left[k] === v)
  return Object.freeze({ ...left, ...right })
}
export function append(log: Log, parts: string[]): Log {
  let clock = 0
  for (const key in log) clock = Math.max(clock, Number.parseInt(key.slice(0, 8), 16))
  const id = (clock + 1).toString(16).padStart(8, '0') + crypto.randomUUID().replaceAll('-', '')
  return Object.freeze({ ...log, [id]: JSON.stringify(parts) })
}
export function* operations(log: Log): Generator<[string, string[]]> {
  let clock = 0
  for (const id of Object.keys(log).sort()) {
    check(/^[0-9a-f]{40}$/.test(id))
    const time = Number.parseInt(id.slice(0, 8), 16)
    check(time > 0 && time <= clock + 1)
    clock = time
    const parts: unknown = JSON.parse(log[id]!)
    check(Array.isArray(parts) && parts.length > 0 && parts.every((s) => typeof s === 'string' && s.isWellFormed()))
    yield [id, parts]
  }
}

/** Older positions stay as anchors when their item is deleted or moved.
 * Children are inserted in ascending clock order and visited newest first.
 * A stack keeps long paragraphs from overflowing the call stack. */
export class Sequence<T> {
  private readonly children = new Map<string, string[]>()
  readonly entries = new Map<string, T>()
  insert(id: string, parent: string, value: T) {
    check(parent === '' || this.entries.has(parent))
    this.entries.set(id, value)
    const siblings = this.children.get(parent) ?? []
    siblings.push(id)
    this.children.set(parent, siblings)
  }
  *walk(): Generator<[string, T]> {
    const stack = [...(this.children.get('') ?? [])]
    while (stack.length) {
      const id = stack.pop()!
      yield [id, this.entries.get(id)!]
      const children = this.children.get(id)
      if (children) for (const child of children) stack.push(child)
    }
  }
}
export function position(start: number, length: number, limit: number) {
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(length) || start < 0 || length < 0 || start + length > limit)
    throw new RangeError('Selection outside the sequence')
}
