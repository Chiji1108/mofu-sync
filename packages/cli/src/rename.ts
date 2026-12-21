import type { SchemaIR } from '@mofu-sync/definition/schema'
import { renamedChecks } from './constraints.ts'

// Each step names its sources as they stood before that step. Table and
// column renames may be supplied in either order. Never infer a rename from
// two similar shapes or match a destination to a second source by accident.
export type Rename = { table?: string; from: string; to: string }

export function parseRenames(inputs: string[]): Rename[] {
  return inputs.map(input => {
    const [path, to, ...extra] = input.split('=')
    const parts = path?.split('.') ?? []
    if (extra.length || !path || parts.length > 2 || parts.some(s => !s) || !to || to.includes('.'))
      throw new Error('Use --rename oldTable=newTable or --rename oldTable.oldColumn=newColumn')
    return parts.length === 1 ? { from: path, to } : { table: parts[0]!, from: parts[1]!, to }
  })
}

export function renamed(source: string, steps: readonly Rename[][]) {
  let name = source
  const columns = new Map<string, string>()
  for (const step of steps) {
    const changes = step.filter(r => r.table === name)
    for (const [original, current] of columns) {
      const change = changes.find(r => r.from === current)
      if (change) columns.set(original, change.to)
    }
    for (const { from, to } of changes) if (!columns.has(from)) columns.set(from, to)
    name = step.find(r => r.table === undefined && r.from === name)?.to ?? name
  }
  return { table: name, column: (column: string) => columns.get(column) ?? column }
}

const quote = (s: string) => '"' + s.replaceAll('"', '""') + '"'

export function renamePlan(before: SchemaIR, after: SchemaIR, renames: Rename[]) {
  const statements: string[] = []
  if (!renames.length) return { statements, previous: before }
  const sources = new Set<string>()
  const targets = new Set<string>()
  const ordered = [...renames].sort((a, b) => Number(!a.table) - Number(!b.table))
  for (const { table, from, to } of ordered) {
    const source = before.tables.find(t => t.name === (table ?? from))
    const field = source?.columns.find(c => c.name === from)
    if (!source || (table !== undefined && !field))
      throw new Error('Unknown rename source ' + (table ? quote(table) + '.' : '') + quote(from))
    const dest = table === undefined ? to : renamed(table, [renames]).table
    const target = after.tables.find(t => t.name === dest)
    const next = target?.columns.find(c => c.name === to)
    if (!target || (table !== undefined && !next)) throw new Error('Unknown rename destination ' + quote(to))
    if (from === to || sources.has(JSON.stringify([table, from])) || targets.has(JSON.stringify([table, to])))
      throw new Error('Each rename must have a distinct source and destination')
    sources.add(JSON.stringify([table, from]))
    targets.add(JSON.stringify([table, to]))
    if (source.sync && (!table || !field?.local || !next?.local))
      throw new Error('Cannot rename a synced table or shared column. Add a new field, transfer the data and reconcile pending edits first.')
    const existing = table === undefined ? before.tables : source.columns
    const kept = table === undefined ? after.tables : target.columns
    if (existing.some(item => item.name !== from && item.name.toLowerCase() === to.toLowerCase()) ||
        kept.some(item => item.name === from))
      throw new Error('Rename ' + quote(from) + ' to an unused name and remove the old declaration')
    const change = (old: string, name: string) => table !== undefined
      ? 'ALTER TABLE ' + quote(table) + ' RENAME COLUMN ' + quote(old) + ' TO ' + quote(name)
      : 'ALTER TABLE ' + quote(old) + ' RENAME TO ' + quote(name)
    if (from.toLowerCase() === to.toLowerCase()) {
      const temp = '_mofu_rename_' + statements.length
      statements.push(change(from, temp), change(temp, to))
    } else statements.push(change(from, to))
  }

  const previous = structuredClone(before)
  for (const t of previous.tables) {
    const old = t.name
    const { table, column } = renamed(old, [renames])
    t.name = table
    t.key = t.key.map(column)
    for (const index of t.indexes) index.columns = index.columns.map(column)
    for (const c of t.columns) {
      const next = column(c.name)
      if (old !== table || c.name !== next) statements.push(...renamedChecks(old, c, table, next))
      c.name = next
      if (c.references !== undefined) c.references = renamed(c.references, [renames]).table
      if (c.logical?.type === 'ref') c.logical.table = renamed(c.logical.table, [renames]).table
    }
  }
  return { statements, previous }
}
