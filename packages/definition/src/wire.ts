// The messages of `messages.ts` as the bytes a socket carries: protobuf, as proto/mofu/v1/sync.proto says them. Nothing
// but this file and what holds a socket knows the format.

import { create, fromBinary, toBinary, type MessageInitShape } from '@bufbuild/protobuf'
import { BinaryWriter, WireType } from '@bufbuild/protobuf/wire'
import * as pb from './gen/mofu/v1/sync_pb.js'
import type { Ask, Attach, Attached, Change, Changes, FromActor, FromDevice, Hello, Key, Operation, Page, Push, Refused, Result, Said, Say, Stored, Unread, Value, Values, Welcome } from './messages.ts'
import { fromBase64, toBase64, type Scalar } from './merge.ts'

type Hex = { toHex(): string }
const toHex = (bytes: Uint8Array) => (bytes as unknown as Hex).toHex()
const fromHex = (hex: string): Uint8Array => (Uint8Array as unknown as { fromHex(hex: string): Uint8Array }).fromHex(hex)
const big = (n: number) => BigInt(n)

/** An integer that was read is outside the range of a synced integer: a number here would hold another in its place. */
class Outside extends Error {}
/** Every integer a message says is read here, and nowhere else. */
const whole = (n: bigint): number => {
  if (n < -Number.MAX_SAFE_INTEGER || n > Number.MAX_SAFE_INTEGER) throw new Outside('mofu: a message says an integer outside the range of a synced integer')
  return Number(n)
}

/** The tables of a manifest whose columns hold bytes: a message has them as base64, and the wire as they are. */
export type Typed = { readonly tables: readonly { readonly name: string; readonly columns: readonly { readonly name: string; readonly type: string }[] }[] }

type Kind = MessageInitShape<typeof pb.ValueSchema>['kind']
// A number is held here as a double. One that is a whole number a double holds exactly goes as an integer, and every other as the
// double it is: 1e20 is a whole number, and no 64-bit integer.
const kindOf = (v: Value, blob: boolean): Kind =>
  v === null ? undefined : typeof v === 'string' ? (blob ? { case: 'blob', value: fromBase64(v) } : { case: 'text', value: v }) : Number.isSafeInteger(v) ? { case: 'integer', value: big(v) } : { case: 'real', value: v }
const value = (v: Value) => ({ kind: kindOf(v, false) })
/** What a key of a map holds. */
const held = (v: Scalar): MessageInitShape<typeof pb.Write_EntrySchema>['value'] =>
  v === null ? undefined : typeof v === 'boolean' ? { case: 'truth', value: v } : typeof v === 'string' ? { case: 'text', value: v } : Number.isSafeInteger(v) ? { case: 'integer', value: big(v) } : { case: 'real', value: v }
const key = (k: Key) => ({ values: k.map(value) })
const valueOf = (k: pb.Value['kind'] | pb.Cell['value'] | undefined): Value =>
  k?.case === undefined ? null : k.case === 'integer' ? whole(k.value) : k.case === 'blob' ? toBase64(k.value) : k.value
const keyOf = (k: pb.Key | undefined): Key => (k?.values ?? []).map((v) => valueOf(v.kind))

/** The tables and columns a message speaks of, each given a place as it is first said. */
class Naming {
  readonly names: { table: string; columns: string[] }[] = []
  private tables = new Map<string, { at: number; columns: Map<string, number>; blobs: ReadonlySet<string> }>()
  private blobs: ReadonlyMap<string, ReadonlySet<string>>
  constructor(blobs: ReadonlyMap<string, ReadonlySet<string>>) {
    this.blobs = blobs
  }
  table(name: string) {
    let t = this.tables.get(name)
    if (!t) this.tables.set(name, (t = { at: this.names.push({ table: name, columns: [] }) - 1, columns: new Map(), blobs: this.blobs.get(name) ?? none }))
    return t
  }
  column(t: ReturnType<Naming['table']>, name: string) {
    let at = t.columns.get(name)
    if (at === undefined) t.columns.set(name, (at = this.names[t.at]!.columns.push(name) - 1))
    return at
  }
  cells(t: ReturnType<Naming['table']>, values: Values) {
    return Object.entries(values).map(([c, v]) => ({ column: this.column(t, c), value: kindOf(v, t.blobs.has(c)) }))
  }
  versions(t: ReturnType<Naming['table']>, versions: Record<string, number> = {}) {
    return Object.entries(versions).map(([c, v]) => ({ column: this.column(t, c), version: big(v) }))
  }
}
const none: ReadonlySet<string> = new Set()

/** What reads the places of a message's `names` back. */
const named = (names: pb.Names[]) => ({
  table: (at: number) => names[at]!.table,
  values: (at: number, cells: pb.Cell[]): Values => Object.fromEntries(cells.map((c) => [names[at]!.columns[c.column]!, valueOf(c.value)])),
  versions: (at: number, versions: pb.ColumnVersion[]): Record<string, number> | undefined =>
    versions.length === 0 ? undefined : Object.fromEntries(versions.map((v) => [names[at]!.columns[v.column]!, whole(v.version)])),
  column: (at: number, column: number) => names[at]!.columns[column]!,
})

const outcomes = { applied: pb.Result_Outcome.APPLIED, rejected: pb.Result_Outcome.REJECTED, gone: pb.Result_Outcome.GONE, reset: pb.Result_Outcome.RESET } as const
const reasons = { unauthenticated: pb.Refused_Reason.UNAUTHENTICATED, refused: pb.Refused_Reason.REFUSED, ended: pb.Refused_Reason.ENDED } as const
const refusals = { 'too large': pb.Attached_Refusal.TOO_LARGE, taken: pb.Attached_Refusal.TAKEN } as const
const nameOf = <T extends Record<string, number>>(of: T, n: number): keyof T & string => {
  const found = Object.entries(of).find(([, v]) => v === n)
  if (!found) throw new Error('mofu: a message says something this version does not know')
  return found[0]
}

/** What writes messages, for one sync contract. */
export function encoder(manifest: Typed) {
  const blobs = new Map(manifest.tables.map((t) => [t.name, new Set(t.columns.filter((c) => c.type === 'blob').map((c) => c.name)) as ReadonlySet<string>]))

  const operation = (naming: Naming, op: Operation): MessageInitShape<typeof pb.OperationSchema> => {
    const t = naming.table(op.table)
    const on = (w: { on?: number }) => (w.on === undefined ? undefined : big(w.on))
    const kind: MessageInitShape<typeof pb.OperationSchema>['kind'] =
      op.kind === 'delete'
        ? { case: 'delete', value: {} }
        : op.kind === 'insert'
          ? { case: 'insert', value: { values: naming.cells(t, op.values), after: op.after === undefined ? undefined : fromHex(op.after), seen: big(op.seen), parent: op.parent === undefined ? undefined : fromHex(op.parent), at: op.at === undefined ? undefined : big(op.at) } }
          : {
              case: 'update',
              value: {
                at: op.at === undefined ? undefined : big(op.at),
                writes: [
                  ...Object.entries(op.values ?? {}).map(([c, w]) => ({ column: naming.column(t, c), on: on(w), kind: { case: 'assign' as const, value: { value: { kind: kindOf(w.value, t.blobs.has(c)) }, base: big(w.base) } } })),
                  ...Object.entries(op.amounts ?? {}).map(([c, w]) => ({ column: naming.column(t, c), on: on(w), kind: { case: 'amount' as const, value: value(w.amount) } })),
                  ...Object.entries(op.payloads ?? {}).map(([c, w]) => ({ column: naming.column(t, c), on: on(w), kind: { case: 'payload' as const, value: fromBase64(w.payload) } })),
                  ...Object.entries(op.elements ?? {}).map(([c, w]) => ({ column: naming.column(t, c), on: on(w), kind: { case: 'elements' as const, value: { added: w.added.map(value), removed: w.removed.map(value) } } })),
                  ...Object.entries(op.entries ?? {}).map(([c, w]) => ({ column: naming.column(t, c), on: on(w), kind: { case: 'entries' as const, value: { set: Object.entries(w.set).map(([key, v]) => ({ key, value: held(v) })), removed: w.removed } } })),
                ],
              },
            }
    return { seq: big(op.seq), table: t.at, key: key(op.key), gen: fromHex(op.gen), atomic: op.atomic === undefined ? undefined : big(op.atomic), kind }
  }

  const fromDevice = (m: FromDevice): MessageInitShape<typeof pb.FromDeviceSchema>['message'] => {
    switch (m.type) {
      case 'hello':
        return { case: 'hello', value: { contract: fromHex(m.contract), client: m.client, account: m.account, actor: m.actor ?? undefined, cursor: m.cursor === null ? undefined : big(m.cursor), syncedIdentity: m.syncedIdentity ?? undefined } }
      case 'push': {
        const naming = new Naming(blobs)
        const operations = m.ops.map((op) => operation(naming, op))
        return { case: 'push', value: { batch: big(m.batch), names: naming.names, operations, own: (m.own ?? []).map(([after, through]) => ({ after: big(after), through: big(through) })) } }
      }
      case 'next':
        return { case: 'next', value: {} }
      case 'ask':
        return {
          case: 'ask',
          value: {
            request: big(m.request),
            table: m.table,
            of:
              'keys' in m
                ? { case: 'keys', value: { keys: m.keys.map(key) } }
                : { case: 'partition', value: { partition: value(m.partition), side: m.before !== undefined ? { case: 'before', value: big(m.before) } : m.after !== undefined ? { case: 'after', value: big(m.after) } : undefined } },
          },
        }
      case 'say':
        return { case: 'say', value: { kind: 'event' in m ? { case: 'event', value: JSON.stringify(m.event) } : { case: 'presence', value: { speaker: m.speaker, value: m.presence === null ? undefined : JSON.stringify(m.presence) } } } }
      case 'attach':
        return { case: 'attach', value: { id: fromHex(m.id), size: big(m.size), mediaType: m.mediaType } }
    }
  }

  const change = (naming: Naming, c: Change): MessageInitShape<typeof pb.ChangeSchema> => {
    const t = naming.table(c.table)
    const written = () => {
      const w = c as Extract<Change, { kind: 'insert' | 'update' }>
      return { gens: (w.gens ?? []).map(fromHex), values: naming.cells(t, w.values), versions: naming.versions(t, w.versions), restarted: naming.versions(t, w.restarted) }
    }
    return {
      table: t.at,
      key: key(c.key),
      gen: fromHex(c.gen),
      kind: c.kind === 'delete' ? { case: 'delete', value: {} } : c.kind === 'insert' ? { case: 'insert', value: { arrival: big(c.arrival), written: written() } } : { case: 'update', value: { written: written() } },
    }
  }
  /** The rows of a `Changes` or a `Page` with their names, as the fields 1 and 2 of either. Written once for all who are sent the same rows. */
  const written = new WeakMap<readonly Change[], Uint8Array<ArrayBuffer>>()
  const rows = (changes: readonly Change[]): Uint8Array<ArrayBuffer> => {
    let bytes = written.get(changes)
    if (bytes) return bytes
    const naming = new Naming(blobs)
    const bodies = changes.map((c) => toBinary(pb.ChangeSchema, create(pb.ChangeSchema, change(naming, c))))
    const w = new BinaryWriter()
    for (const n of naming.names) w.tag(1, WireType.LengthDelimited).bytes(toBinary(pb.NamesSchema, create(pb.NamesSchema, n)))
    for (const b of bodies) w.tag(2, WireType.LengthDelimited).bytes(b)
    written.set(changes, (bytes = w.finish()))
    return bytes
  }
  /** A message of rows: field `at` of a `FromActor`, its rows followed by the rest of it. */
  const withRows = (at: number, changes: readonly Change[], rest: Uint8Array): Uint8Array<ArrayBuffer> => {
    const body = rows(changes)
    return new BinaryWriter().tag(at, WireType.LengthDelimited).uint32(body.length + rest.length).raw(body).raw(rest).finish()
  }

  const said = (m: Said): MessageInitShape<typeof pb.SaidSchema>['kind'] =>
    'event' in m ? { case: 'event', value: { identity: m.identity ?? undefined, value: JSON.stringify(m.event) } } : { case: 'presence', value: { connection: m.connection, identity: m.identity, speaker: m.speaker, value: m.presence === null ? undefined : JSON.stringify(m.presence) } }
  const attached = (m: Attached): MessageInitShape<typeof pb.AttachedSchema>['answer'] =>
    'stored' in m ? { case: 'stored', value: true } : 'upload' in m ? { case: 'upload', value: m.upload } : { case: 'refused', value: refusals[m.refused] }

  return {
    /** What a device sends. */
    fromDevice: (m: FromDevice): Uint8Array<ArrayBuffer> => toBinary(pb.FromDeviceSchema, create(pb.FromDeviceSchema, { message: fromDevice(m) })),
    /** What an actor sends. */
    fromActor(m: FromActor): Uint8Array<ArrayBuffer> {
      switch (m.type) {
        case 'changes': {
          const rest = create(pb.ChangesSchema, {
            after: m.after === undefined ? undefined : big(m.after),
            version: big(m.version),
            caughtUp: m.caughtUp ?? false,
            more: m.more ?? false,
            batch: m.batch && { number: big(m.batch.number), after: big(m.batch.after), version: big(m.batch.version) },
            results: (m.results ?? []).map(([seq, result, reason]) => ({ seq: big(seq), outcome: outcomes[result], reason })),
          })
          return withRows(4, m.changes, toBinary(pb.ChangesSchema, rest))
        }
        case 'page': {
          const rest = create(pb.PageSchema, {
            request: big(m.request),
            ranges: m.ranges.map((r) => ({ partition: value(r.partition), after: big(r.after), through: r.through === undefined ? undefined : big(r.through) })),
            version: big(m.version),
            gone: (m.gone ?? []).map(key),
          })
          return withRows(5, m.rows, toBinary(pb.PageSchema, rest))
        }
      }
      const message: MessageInitShape<typeof pb.FromActorSchema>['message'] =
        m.type === 'welcome'
          ? { case: 'welcome', value: { actor: m.actor, identity: m.identity, version: big(m.version), lastBatch: big(m.lastBatch), fullResync: m.fullResync } }
          : m.type === 'incompatible'
            ? { case: 'incompatible', value: {} }
            : m.type === 'refused'
              ? { case: 'refused', value: { reason: reasons[m.reason] } }
              : m.type === 'said'
                ? { case: 'said', value: { kind: said(m) } }
                : m.type === 'attached'
                  ? { case: 'attached', value: { id: fromHex(m.id), answer: attached(m) } }
                  : { case: 'stored', value: { id: fromHex(m.id) } }
      return toBinary(pb.FromActorSchema, create(pb.FromActorSchema, { message }))
    },
  }
}

const operationOf = (names: ReturnType<typeof named>, op: pb.Operation): Operation => {
  const base = { seq: whole(op.seq), table: names.table(op.table), key: keyOf(op.key), gen: toHex(op.gen), ...(op.atomic !== undefined && { atomic: whole(op.atomic) }) }
  if (op.kind.case === 'delete') return { ...base, kind: 'delete' }
  if (op.kind.case === 'insert') {
    const i = op.kind.value
    return { ...base, kind: 'insert', values: names.values(op.table, i.values), ...(i.after !== undefined && { after: toHex(i.after) }), seen: whole(i.seen), ...(i.parent !== undefined && { parent: toHex(i.parent) }), ...(i.at !== undefined && { at: whole(i.at) }) }
  }
  if (op.kind.case !== 'update') throw new Error('mofu: an operation is of no kind this version knows')
  const out: Extract<Operation, { kind: 'update' }> = { ...base, kind: 'update', ...(op.kind.value.at !== undefined && { at: whole(op.kind.value.at) }) }
  for (const w of op.kind.value.writes) {
    const c = names.column(op.table, w.column)
    const on = w.on === undefined ? {} : { on: whole(w.on) }
    if (w.kind.case === 'assign') (out.values ??= {})[c] = { value: valueOf(w.kind.value.value?.kind), base: whole(w.kind.value.base), ...on }
    else if (w.kind.case === 'amount') (out.amounts ??= {})[c] = { amount: valueOf(w.kind.value.kind) as number, ...on }
    else if (w.kind.case === 'payload') (out.payloads ??= {})[c] = { payload: toBase64(w.kind.value), ...on }
    else if (w.kind.case === 'entries') (out.entries ??= {})[c] = { set: Object.fromEntries(w.kind.value.set.map((e) => [e.key, e.value.case === 'truth' ? e.value.value : valueOf(e.value)])), removed: w.kind.value.removed, ...on }
    else if (w.kind.case === 'elements') (out.elements ??= {})[c] = { added: w.kind.value.added.map((v) => valueOf(v.kind) as string | number), removed: w.kind.value.removed.map((v) => valueOf(v.kind) as string | number), ...on }
    else throw new Error('mofu: a write is of no kind this version knows')
  }
  return out
}

/** An operation, or that it says an integer outside the range: that one is rejected, and not the batch it is in. */
const read = (names: ReturnType<typeof named>, op: pb.Operation): Operation | Unread => {
  try {
    return operationOf(names, op)
  } catch (e) {
    if (e instanceof Outside) return { seq: whole(op.seq), unread: 'an integer outside the range of a synced integer', ...(op.atomic !== undefined && { atomic: Number(op.atomic) }) }
    throw e
  }
}
const isUnread = (op: Operation | Unread): op is Unread => 'unread' in op

/** What a device sent. It throws where the bytes are no message, or one of a kind this version does not know. */
export function fromDevice(bytes: Uint8Array): FromDevice {
  const { message: m } = fromBinary(pb.FromDeviceSchema, bytes)
  switch (m.case) {
    case 'hello':
      return { type: 'hello', contract: toHex(m.value.contract), client: m.value.client, account: m.value.account, actor: m.value.actor ?? null, cursor: m.value.cursor === undefined ? null : whole(m.value.cursor), syncedIdentity: m.value.syncedIdentity ?? null } satisfies Hello
    case 'push': {
      const names = named(m.value.names)
      const all = m.value.operations.map((op) => read(names, op))
      const unread = all.filter(isUnread)
      return { type: 'push', batch: whole(m.value.batch), ops: all.filter((op): op is Operation => !isUnread(op)), ...(unread.length > 0 && { unread }), ...(m.value.own.length > 0 && { own: m.value.own.map((s) => [whole(s.after), whole(s.through)] as [number, number]) }) } satisfies Push
    }
    case 'next':
      return { type: 'next' }
    case 'ask': {
      const { request, table, of } = m.value
      const base = { type: 'ask' as const, request: whole(request), table }
      if (of.case === 'keys') return { ...base, keys: of.value.keys.map(keyOf) } satisfies Ask
      if (of.case !== 'partition') throw new Error('mofu: an ask is of no kind this version knows')
      const partition = valueOf(of.value.partition?.kind)
      const { side } = of.value
      return (side.case === 'before' ? { ...base, partition, before: whole(side.value) } : side.case === 'after' ? { ...base, partition, after: whole(side.value) } : { ...base, partition }) satisfies Ask
    }
    case 'say': {
      const { kind } = m.value
      if (kind.case === 'event') return { type: 'say', event: JSON.parse(kind.value) } satisfies Say
      if (kind.case !== 'presence') throw new Error('mofu: a say is of no kind this version knows')
      return { type: 'say', speaker: kind.value.speaker, presence: kind.value.value === undefined ? null : JSON.parse(kind.value.value) } satisfies Say
    }
    case 'attach':
      return { type: 'attach', id: toHex(m.value.id), size: whole(m.value.size), mediaType: m.value.mediaType } satisfies Attach
  }
  throw new Error('mofu: a message is of no kind this version knows')
}

const changeOf = (names: ReturnType<typeof named>, c: pb.Change): Change => {
  const base = { table: names.table(c.table), key: keyOf(c.key), gen: toHex(c.gen) }
  if (c.kind.case === 'delete') return { ...base, kind: 'delete' }
  if (c.kind.case !== 'insert' && c.kind.case !== 'update') throw new Error('mofu: a change is of no kind this version knows')
  const w = c.kind.value.written
  const versions = names.versions(c.table, w?.versions ?? [])
  const restarted = names.versions(c.table, w?.restarted ?? [])
  const written = { ...(w && w.gens.length > 0 && { gens: w.gens.map(toHex) }), values: names.values(c.table, w?.values ?? []), ...(versions && { versions }), ...(restarted && { restarted }) }
  return c.kind.case === 'insert' ? { ...base, kind: 'insert', arrival: whole(c.kind.value.arrival), ...written } : { ...base, kind: 'update', ...written }
}

/** What an actor sent. It throws where the bytes are no message, or one of a kind this version does not know. */
export function fromActor(bytes: Uint8Array): FromActor {
  const { message: m } = fromBinary(pb.FromActorSchema, bytes)
  switch (m.case) {
    case 'welcome':
      return { type: 'welcome', actor: m.value.actor, identity: m.value.identity, version: whole(m.value.version), lastBatch: whole(m.value.lastBatch), fullResync: m.value.fullResync } satisfies Welcome
    case 'incompatible':
      return { type: 'incompatible' }
    case 'refused':
      return { type: 'refused', reason: nameOf(reasons, m.value.reason) } satisfies Refused
    case 'changes': {
      const v = m.value
      const names = named(v.names)
      const results = v.results.map((r): Result => (r.reason === undefined ? [whole(r.seq), nameOf(outcomes, r.outcome)] : [whole(r.seq), nameOf(outcomes, r.outcome), r.reason]))
      return {
        type: 'changes',
        changes: v.changes.map((c) => changeOf(names, c)),
        ...(v.after !== undefined && { after: whole(v.after) }),
        version: whole(v.version),
        ...(v.caughtUp && { caughtUp: true }),
        ...(v.more && { more: true }),
        ...(v.batch && { batch: { number: whole(v.batch.number), after: whole(v.batch.after), version: whole(v.batch.version) }, results }),
      } satisfies Changes
    }
    case 'page': {
      const v = m.value
      const names = named(v.names)
      return {
        type: 'page',
        request: whole(v.request),
        rows: v.rows.map((c) => changeOf(names, c) as Extract<Change, { kind: 'insert' }>),
        ranges: v.ranges.map((r) => ({ partition: valueOf(r.partition?.kind), after: whole(r.after), ...(r.through !== undefined && { through: whole(r.through) }) })),
        version: whole(v.version),
        gone: v.gone.map(keyOf),
      } satisfies Page
    }
    case 'said': {
      const { kind } = m.value
      if (kind.case === 'event') return { type: 'said', identity: kind.value.identity ?? null, event: JSON.parse(kind.value.value) } satisfies Said
      if (kind.case !== 'presence') throw new Error('mofu: a said is of no kind this version knows')
      return { type: 'said', connection: kind.value.connection, identity: kind.value.identity, speaker: kind.value.speaker, presence: kind.value.value === undefined ? null : JSON.parse(kind.value.value) } satisfies Said
    }
    case 'attached': {
      const id = toHex(m.value.id)
      const { answer } = m.value
      if (answer.case === 'stored') return { type: 'attached', id, stored: true } satisfies Attached
      if (answer.case === 'upload') return { type: 'attached', id, upload: answer.value } satisfies Attached
      if (answer.case === 'refused') return { type: 'attached', id, refused: nameOf(refusals, answer.value) } satisfies Attached
      break
    }
    case 'stored':
      return { type: 'stored', id: toHex(m.value.id) } satisfies Stored
  }
  throw new Error('mofu: a message is of no kind this version knows')
}
