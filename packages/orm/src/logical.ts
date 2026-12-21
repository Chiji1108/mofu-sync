import { validLogical, type Logical } from '@mofu-sync/definition/schema'

declare const domain: unique symbol
export type ID<Name extends string> = string & { readonly [domain]: ['id', Name] }
export type DateOnly = string & { readonly [domain]: 'date' }
export type TimeOnly = string & { readonly [domain]: 'time' }
export type Instant = number & { readonly [domain]: 'instant' }

function checked<T extends string | number>(type: Logical, value: string | number): T {
  if (!validLogical(type, value)) throw new TypeError('Invalid ' + type.type)
  return value as T
}

/** Every generated ID has its own factory. An omitted id can be generated offline. */
export function ids<const Name extends string>(name: Name) {
  return (value: string = crypto.randomUUID()): ID<Name> => checked<ID<Name>>({ type: 'id', name }, value)
}
export const dateOnly = (yyyyMMdd: string): DateOnly => checked<DateOnly>({ type: 'date' }, yyyyMMdd)
export const timeOnly = (hhmmss: string): TimeOnly => checked<TimeOnly>({ type: 'time' }, hhmmss)
export const instant = (value: Date | number): Instant =>
  checked<Instant>({ type: 'instant' }, value instanceof Date ? value.getTime() : value)
