import type { ColumnIR, ColumnKind } from './schema.ts'
import type { Constraints, Resolution } from './constraints.ts'
import { portableData, validateExtension, type ExtensionIR } from './extensions.ts'

export type Column = Omit<ColumnIR, 'name'>
type Options<T> = { nullable?: boolean; default?: T }
type Family = ColumnKind | 'logical' | 'extension'
type Scalar = 'text' | 'integer' | 'real' | 'boolean'
type Strategy<K extends Family> = K extends Scalar
  ? 'first' | 'latestEdit' | 'rejectConflict' | (K extends 'boolean' ? 'any' | 'all' : K extends 'integer' | 'real' ? 'min' | 'max' : never)
  : never

/** Immutable declarations. Only the data inside a declaration enters the IR. */
class Field<K extends Family, Default extends string | number | boolean = never> {
  declare private readonly family: K
  readonly spec: Column
  constructor(spec: Column) { this.spec = spec }

  private with(patch: Partial<Column>) { return new Field<K, Default>({ ...this.spec, ...patch }) }

  nullable(this: Field<K, Default> & (K extends 'counter' | 'map' | 'set' ? never : unknown)): Field<K, Default> {
    return this.with({ nullable: true })
  }

  default(value: Default) { return this.with({ default: value }) }
  local() { return this.with({ local: true }) }

  resolve(strategy: Strategy<K>) { return this.with({ resolve: strategy as Resolution }) }

  private bound(key: keyof Constraints, n: number) {
    return this.with({ constraints: { ...this.spec.constraints, [key]: n } })
  }
  min(this: Field<K, Default> & (K extends 'text' | 'integer' | 'real' ? unknown : never), n: number): Field<K, Default> {
    return this.bound(this.spec.kind === 'text' ? 'minLength' : 'minimum', n)
  }
  max(this: Field<K, Default> & (K extends 'text' | 'integer' | 'real' ? unknown : never), n: number): Field<K, Default> {
    return this.bound(this.spec.kind === 'text' ? 'maxLength' : 'maximum', n)
  }
  gt(this: Field<K, Default> & (K extends 'integer' | 'real' ? unknown : never), n: number): Field<K, Default> {
    return this.bound('exclusiveMinimum', n)
  }
  lt(this: Field<K, Default> & (K extends 'integer' | 'real' ? unknown : never), n: number): Field<K, Default> {
    return this.bound('exclusiveMaximum', n)
  }
  positive(this: Field<K, Default> & (K extends 'integer' | 'real' ? unknown : never)): Field<K, Default> {
    return this.bound('exclusiveMinimum', 0)
  }
}

export type Declaration = Column | Field<Family, string | number | boolean>
export const specOf = (input: Declaration): Column => 'spec' in input ? input.spec : input
const column = (kind: ColumnKind, options: Options<string | number | boolean> = {}): Column => ({
  kind,
  nullable: options.nullable ?? false,
  local: false,
  ...(options.default !== undefined && { default: options.default }),
})

export const text = (options?: Options<string>) => new Field<'text', string>(column('text', options))
export const integer = (options?: Options<number>) => new Field<'integer', number>(column('integer', options))
/** A local INTEGER PRIMARY KEY. Omit it on insert to ask SQLite for a rowid. */
export const rowId = (): Column => ({ ...column('integer'), generated: 'rowid' })
export const real = (options?: Options<number>) => new Field<'real', number>(column('real', options))
export const boolean = (options?: Options<boolean>) => new Field<'boolean', boolean>(column('boolean', options))

/** A nominal, nonempty text id. Use one name per identity domain. */
export const id = (name: string) => new Field<'logical'>({ ...column('text'), logical: { type: 'id', name } })

/** Infer the target's single id, text or integer key when schema() runs.
 * Defaults are validated against that key. Nominal ids require explicit values. */
export const ref = (table: string, options?: Options<string | number>) =>
  new Field<'logical', string | number>({ ...column('text', options), logical: { type: 'ref', table, name: '' } })

export const enumeration = <const V extends readonly string[]>(
  name: string, values: V, options?: Options<NoInfer<V[number]>>,
) => new Field<'logical', V[number]>({ ...column('text', options), logical: { type: 'enum', name, values: [...values] } })

/** Gregorian YYYY-MM-DD without a time zone. */
export const dateOnly = (options?: Options<never>) =>
  new Field<'logical'>({ ...column('text', options), logical: { type: 'date' } })
/** A wall clock time HH:mm:ss, independent of time zone and calendar date. */
export const timeOnly = (options?: Options<never>) =>
  new Field<'logical'>({ ...column('text', options), logical: { type: 'time' } })
/** UTC milliseconds since the Unix epoch. */
export const instant = (options?: Options<never>) =>
  new Field<'logical'>({ ...column('integer', options), logical: { type: 'instant' } })

/** A named binary merge format is supplied separately by TypeScript hosts. */
export const bytes = (options?: Options<never> & { format?: string }) => new Field<'bytes'>({
  ...column('bytes', options),
  ...(options?.format !== undefined && { payload: options.format }),
})
/** Adds the difference made on each device. */
export const counter = () => new Field<'counter'>(column('counter', { default: 0 }))
/** A JSON array of distinct strings and numbers. Changes sync per element. */
export const set = () => new Field<'set'>(column('set', { default: '[]' }))
/** A JSON object of scalar values. Changes sync per entry. */
export const map = () => new Field<'map'>(column('map', { default: '{}' }))
export const attachment = (options?: Options<never>) => new Field<'attachment'>(column('attachment', options))

/** A portable type built on Mofu's merge rules. Implement its codec in the
 * named modules. A schema declaring no such column imports none of them. */
export function defineExtension(spec: ExtensionIR) {
  portableData(spec)
  validateExtension(spec)
  const extension: ExtensionIR = structuredClone(spec)
  return (options: { nullable?: boolean } = {}) => {
    const kind = extension.storage === 'operations' ? 'map' : extension.storage === 'value' ? 'text' : extension.storage
    const base = column(kind, { nullable: options.nullable, ...(extension.empty && { default: kind === 'set' ? '[]' : '{}' }) })
    return new Field<'extension'>({ ...base, extension })
  }
}

/** Kept when a remote write changes the row, absent from actor storage and the wire. */
export const local = <K extends Family, V extends string | number | boolean>(type: Field<K, V>) => type.local()
