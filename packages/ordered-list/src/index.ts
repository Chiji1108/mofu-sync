import { defineExtension, type ExtensionWrite } from '@mofu-sync/definition/schema'
import { append, check, decode, type Log, operations, position, Sequence, union } from '@mofu-sync/operations'

export const orderedList = defineExtension({
  id: 'mofu.ordered-list',
  version: 1,
  storage: 'operations',
  type: 'OrderedList',
  empty: true,
  typescript: '@mofu-sync/ordered-list',
  swift: 'MofuOrderedList',
  kotlin: 'dev.mofusync.orderedlist',
  artifact: 'dev.mofusync:mofu-ordered-list',
  rust: 'mofu-ordered-list',
})

/** The stable id is independent of an item's current position and value.
 * Use the value for a title, a row id or a key into another synced table. */
export type ListItem = Readonly<{ id: string; value: string }>
type Placement = { id: string; value: string; position: string; removed: boolean }

function read(log: Log) {
  const positions = new Sequence<Placement>()
  const items = new Map<string, Placement>()
  for (const [id, parts] of operations(log)) {
    const [action, ref, text] = parts
    check(ref !== undefined)
    if (action === 'i') {
      check(parts.length === 3)
      const item = { id, value: text!, position: id, removed: false }
      positions.insert(id, ref, item)
      items.set(id, item)
    } else {
      const item = items.get(ref)
      check(item)
      switch (action) {
        case 'm':
          check(parts.length === 3 && positions.entries.get(text!) !== item)
          positions.insert(id, text!, item)
          item.position = id
          break
        case 'v':
          check(parts.length === 3)
          item.value = text!
          break
        case 'd':
          check(parts.length === 2)
          item.removed = true
          break
        default:
          check(false)
      }
    }
  }
  const visible: Placement[] = []
  for (const [pos, item] of positions.walk()) if (item.position === pos && !item.removed) visible.push(item)
  return visible
}

export class OrderedList {
  private readonly log: Log
  private readonly visible: Placement[]
  readonly items: readonly ListItem[]
  constructor(log: Log = {}) {
    this.log = Object.freeze({ ...log })
    this.visible = read(this.log)
    this.items = Object.freeze(this.visible.map(({ id, value }) => Object.freeze({ id, value })))
  }
  get values() {
    return this.items.map((i) => i.value)
  }
  static decode(text: string) {
    return new OrderedList(decode(text))
  }
  static encode(value: OrderedList) {
    check(value instanceof OrderedList)
    return JSON.stringify(value.log)
  }
  static validate({ after }: ExtensionWrite) {
    if (after !== null) read(decode(after))
  }
  merge(other: OrderedList) {
    return new OrderedList(union(this.log, other.log))
  }
  private edit(...op: string[]) {
    return new OrderedList(append(this.log, op))
  }
  private locate(id: string) {
    check(this.items.some((i) => i.id === id))
    return id
  }
  insert(index: number, value: string) {
    position(index, 0, this.items.length)
    return this.edit('i', this.visible[index - 1]?.position ?? '', value)
  }
  append(value: string) {
    return this.insert(this.items.length, value)
  }
  remove(id: string) {
    return this.edit('d', this.locate(id))
  }
  set(id: string, value: string) {
    return this.edit('v', this.locate(id), value)
  }
  /** to is the final zero-based index after the move. */
  move(id: string, to: number) {
    this.locate(id)
    position(to, 1, this.items.length)
    const others = this.visible.filter((i) => i.id !== id)
    return this.edit('m', id, others[to - 1]?.position ?? '')
  }
}
