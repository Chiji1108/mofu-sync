/** Storage and wire primitives stay compatible with plain SQLite. Logical
 * types add domain validation and a per-language, nominal application type. */
export type Logical =
  | { type: 'id'; name: string }
  | { type: 'ref'; table: string; name: string }
  | { type: 'enum'; name: string; values: string[] }
  | { type: 'date' | 'time' | 'instant' }

export function logicalFormat(logical: Logical): string {
  switch (logical.type) {
    case 'id':
      return 'scalar/id/' + logical.name
    case 'ref':
      return 'scalar/ref/' + logical.name + '/' + logical.table
    case 'enum':
      return 'scalar/enum/' + logical.name + '/' + logical.values.join(',')
    default:
      return 'scalar/' + logical.type
  }
}

export function validLogical(logical: Logical, value: unknown): boolean {
  switch (logical.type) {
    case 'id':
    case 'ref':
      return typeof value === 'string' && value.length > 0 && !value.includes('\0') && value.isWellFormed()
    case 'date': {
      if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) return false
      const date = new Date(value + 'T00:00:00Z')
      return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
    }
    case 'time':
      return typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(value)
    case 'instant':
      return typeof value === 'number' && Number.isSafeInteger(value) && value >= -62135596800000 && value <= 253402300799999
    case 'enum':
      return typeof value === 'string' && logical.values.includes(value)
  }
}
