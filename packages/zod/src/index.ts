import type { InputSchema } from '@mofu-sync/orm'
import { z } from 'zod'

/** Use the generated validator inside a Zod 4 pipeline. Rules stay in
 * the Mofu schema. Zod refinements added by a form run in that form. */
export function toZod<I extends object>(schema: InputSchema<I>) {
  return z.transform<I, I>((value, ctx) => {
    const result = schema.validate(value)
    if (!result.issues) return result.value
    for (const issue of result.issues) {
      ctx.issues.push({
        code: 'custom',
        input: value,
        path: [...issue.path],
        message: issue.message,
        params: { table: issue.table, code: issue.code, limit: issue.limit },
      })
    }
    return z.NEVER
  })
}
