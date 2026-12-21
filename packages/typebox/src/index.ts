import type { InputSchema } from '@mofu-sync/orm'
import { Type } from 'typebox'

/** Bring a JSON-compatible Mofu input into a TypeBox 1 schema.
 * The in-process refinement also checks logical domains and Unicode. */
export function toTypeBox<I extends object>(schema: InputSchema<I>) {
  const shape = Type.Unsafe<I>(schema.jsonSchema())
  return Type.Refine(shape, value => !schema.validate(value).issues)
}
