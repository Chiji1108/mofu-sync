import { defineExtension, type ExtensionWrite } from '@mofu-sync/definition/schema'
import { append, check, decode, type Log, operations, position, Sequence, union } from '@mofu-sync/operations'

export const richText = defineExtension({
  id: 'mofu.rich-text',
  version: 1,
  storage: 'operations',
  type: 'RichText',
  empty: true,
  typescript: '@mofu-sync/rich-text',
  swift: 'MofuRichText',
  kotlin: 'dev.mofusync.richtext',
  artifact: 'dev.mofusync:mofu-rich-text',
  rust: 'mofu-rich-text',
})

export type Marks = Readonly<Record<string, string>>
export type Run = Readonly<{ text: string; marks: Marks }>
type Glyph = { id: string; offset: number; char: string; marks: Marks; deleted: boolean }
const anchor = (glyph: Glyph) => glyph.id + ':' + glyph.offset
function valid(key: string) {
  check(/^[a-zA-Z][a-zA-Z0-9_-]{0,62}$/.test(key))
  return key
}

/** Select the characters the author actually saw, even if others later
 * insert between them. Spans refer to positions in an immutable run. */
function read(log: Log) {
  const sequence = new Sequence<Glyph>()
  let total = 0,
    markWork = 0
  for (const [id, op] of operations(log)) {
    const action = op[0]
    if (action === 'i') {
      check(op.length >= 3 && op.length % 2 === 1 && op[2]!.length > 0)
      const marks: Record<string, string> = Object.create(null)
      for (let i = 3; i < op.length; i += 2) marks[valid(op[i]!)] = op[i + 1]!
      Object.freeze(marks)
      let parent = op[1]!,
        offset = 0
      for (const char of op[2]!) {
        check(++total <= 65536)
        const glyph = { id, offset: offset++, char, marks, deleted: false }
        const key = anchor(glyph)
        sequence.insert(key, parent, glyph)
        parent = key
      }
    } else {
      check(action === 'd' || action === 'm' || action === 'u')
      const n = action === 'd' ? 1 : action === 'u' ? 2 : 3
      check(op.length > n)
      const key = action === 'd' ? '' : valid(op[1]!)
      for (const span of op.slice(n)) {
        const args = span.split(':')
        const start = Number(args[1]),
          length = Number(args[2])
        check(args.length === 3 && String(start) === args[1] && String(length) === args[2] && length > 0 && id !== args[0])
        position(start, length, 65536)
        for (let i = start; i < start + length; i++) {
          const glyph = sequence.entries.get(args[0] + ':' + i)
          check(glyph)
          if (action === 'd') glyph.deleted = true
          else {
            markWork += 1 + Object.keys(glyph.marks).length
            check(markWork <= 1_000_000)
            const marks = { ...glyph.marks }
            if (action === 'm') marks[key] = op[2]!
            else delete marks[key]
            glyph.marks = Object.freeze(marks)
          }
        }
      }
    }
  }
  const glyphs: Glyph[] = []
  for (const [, glyph] of sequence.walk()) if (!glyph.deleted) glyphs.push(glyph)
  return glyphs
}

function same(a: Marks, b: Marks) {
  if (a === b) return true
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key])
}

/** Immutable text and inline attributes. Indices count Unicode scalars on
 * every SDK, including emoji outside the basic multilingual plane. */
export class RichText {
  private readonly log: Log
  private readonly glyphs: Glyph[]
  constructor(log: Log = {}) {
    this.log = Object.freeze({ ...log })
    this.glyphs = read(this.log)
  }
  get length() {
    return this.glyphs.length
  }
  get text() {
    return this.glyphs.map((g) => g.char).join('')
  }
  get runs(): Run[] {
    const result: { text: string; marks: Marks }[] = []
    for (const g of this.glyphs) {
      const last = result.at(-1)
      if (last && same(last.marks, g.marks)) last.text += g.char
      else result.push({ text: g.char, marks: { ...g.marks } })
    }
    return result
  }
  static decode(text: string) {
    return new RichText(decode(text))
  }
  static encode(value: RichText) {
    check(value instanceof RichText)
    return JSON.stringify(value.log)
  }
  static validate({ after }: ExtensionWrite) {
    if (after !== null) read(decode(after))
  }
  merge(other: RichText) {
    return new RichText(union(this.log, other.log))
  }
  insert(at: number, text: string, marks?: Marks) {
    position(at, 0, this.length)
    if (!text) return this
    const left = this.glyphs[at - 1]
    const action = ['i', left ? anchor(left) : '', text, ...Object.entries(marks ?? left?.marks ?? {}).flat()]
    return new RichText(append(this.log, action))
  }
  private change(at: number, length: number, op: string[]) {
    position(at, length, this.length)
    if (length === 0) return this
    const end = at + length
    for (let i = at; i < end;) {
      const first = this.glyphs[i]!
      let n = 1
      while (i + n < end && this.glyphs[i + n]!.id === first.id && this.glyphs[i + n]!.offset === first.offset + n) n++
      op.push(anchor(first) + ':' + n)
      i += n
    }
    return new RichText(append(this.log, op))
  }
  delete(at: number, length: number) {
    return this.change(at, length, ['d'])
  }
  format(at: number, length: number, mark: string, value: string | null) {
    return this.change(at, length, value === null ? ['u', mark] : ['m', mark, value])
  }
}
