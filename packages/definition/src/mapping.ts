/** SQLite metadata shared by generated tables and the change tracker. */
export type Column = {
  readonly local?: boolean
  readonly name: string
  readonly notNull: boolean
  readonly primary: boolean
  readonly isUnique: boolean
  readonly default: unknown
  getSQLType(): string
  mapFromDriverValue(value: unknown): unknown
  mapToDriverValue(value: unknown): unknown
}
export const mapping = Symbol.for('mofu:table')
export type Mapping = { name: string; columns: Record<string, Column> }
