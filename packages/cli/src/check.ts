import { DatabaseSync } from 'node:sqlite'
import type { Definition } from '@mofu-sync/definition'

const typeOf = (said: string) => {
  // SQLite's own rules for what a column's declared type means.
  if (/int/i.test(said)) return 'integer'
  if (/char|clob|text/i.test(said)) return 'text'
  if (/blob/i.test(said) || said === '') return 'blob'
  return /real|floa|doub/i.test(said) ? 'real' : 'numeric'
}

/**
 * What is wrong with a device's migrations, run in order on an empty database. In this SQLite "person" is a column, and never the word
 * where there is none, as it may be in the app's: a migration that copies a column the old table lacks fails here.
 */
export function check(definitions: readonly Definition[], migrations: readonly { name: string; sql: string }[]): string[] {
  const db = new DatabaseSync(':memory:', { enableDoubleQuotedStringLiterals: false })
  try {
    for (const { name, sql } of migrations) {
      try {
        db.exec(sql)
      } catch (error) {
        return [`${name}: ${(error as Error).message}`]
      }
    }
    return definitions.flatMap(({ manifest: { actor, tables } }) => tables.flatMap((t) => {
      const columns = new Map(db.prepare('select name, type, "notnull", pk from pragma_table_info(?)').all(t.name).map((c) => [c.name as string, c]))
      if (columns.size === 0) return [`"${t.name}" is synced by "${actor}", and no migration makes it`]
      const wrong = columns.has(actor) ? [] : [`"${t.name}" has no column "${actor}", which says the sync actor a row belongs to`]
      for (const { name, type, nullable } of t.columns) {
        const c = columns.get(name)
        if (!c) wrong.push(`"${t.name}" has no column "${name}"`)
        else if (typeOf(c.type as string) !== type) wrong.push(`"${t.name}"."${name}" is ${c.type || 'of no type'}, and ${type} in the definition`)
        // A key need not say that it is not null.
        else if (!c.pk && !c.notnull !== nullable) wrong.push(`"${t.name}"."${name}" ${c.notnull ? 'is not null' : 'may be null'}, and ${nullable ? 'may be' : 'is not'} in the definition`)
      }
      // A key that is one row's in each sync actor has the actor in it on a device, which holds several.
      const key = [...columns.values()].filter((c) => c.pk && c.name !== actor).sort((a, b) => Number(a.pk) - Number(b.pk)).map((c) => c.name)
      if (key.join() !== t.key.join()) wrong.push(`"${t.name}" has the key (${key.join(', ')}), and (${t.key.join(', ')}) in the definition`)
      return wrong
    }))
  } finally {
    db.close()
  }
}
