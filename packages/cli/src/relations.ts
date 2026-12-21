import type { TableIR } from '@mofu-sync/definition/schema'
import { codec, type } from './codecs.ts'
import { kt, member, modelType, q, rustMember, sw, top, upper } from './names.ts'

const quote = (name: string) => '"' + name.replaceAll('"', '""') + '"'
const names = (t: TableIR) => t.columns.map((c) => c.name)

/** Rename every target column before joining. Source filters and ordering
 * remain unambiguous (including self-references), so SQLite can apply the
 * original WHERE, ORDER BY, LIMIT and OFFSET to a single indexed query. */
export function relations(table: TableIR, tables: TableIR[]) {
  return table.columns.flatMap((field, column) => {
    const { name, logical, references } = field
    const relatedTable = logical?.type === 'ref' ? logical.table : references
    if (relatedTable === undefined) return []
    const target = tables.find((t) => t.name === relatedTable)!
    const key = target.key.find((k) => k !== target.sync?.actor)!
    const source = names(table)
    const fields = names(target)
    const index = fields.indexOf(key)
    let prefix = '_mofu_ref_'
    while (source.some((s) => s.toLowerCase().startsWith(prefix))) prefix += '_'
    const alias = (i: number) => quote(prefix + i)
    const from = (column: string) => quote(table.name) + '.' + quote(column)
    const join = fields.map((c, i) => quote(c) + ' AS ' + alias(i)).join(',')
    const actor = table.sync?.actor
    const sql =
      'SELECT ' +
      source.map(from).join(',') +
      ',_mofu_ref.* FROM ' +
      quote(table.name) +
      ' LEFT JOIN (SELECT ' +
      join +
      ' FROM ' +
      quote(target.name) +
      ') AS _mofu_ref ON ' +
      alias(index) +
      ' COLLATE BINARY = ' +
      from(name) +
      (actor ? ' AND ' + alias(fields.indexOf(actor)) + ' COLLATE BINARY IS ' + from(actor) : '')
    return [
      {
        name,
        id: { ...field, nullable: false },
        sql,
        column,
        index,
        prefix,
        row: modelType(table.name) + 'Row',
        target: target.name,
        related: modelType(target.name) + 'Row',
      },
    ]
  })
}

export function tsRelations(tables: TableIR[]) {
  const entries = tables.flatMap((t) => {
    const refs = relations(t, tables)
    if (!refs.length) return []
    return [
      '  ' + top(t.name) + ': {',
      ...refs.map(
        (r) =>
          `    ${member(r.name)}: new Reference<${r.row}, ${r.related}, ${type(r.id, 0)}>(${top(t.name)}, ${top(r.target)}, ${q(r.name)}, ${r.index}, ${q(r.prefix)}, ${q(r.sql)}),`,
      ),
      '  },',
    ]
  })
  return entries.length ? ['', 'export const relations = {', ...entries, '} as const'] : []
}

export function swiftRelations(t: TableIR, tables: TableIR[]) {
  return relations(t, tables).map(
    (r) =>
      `  public static let ${member(r.name)}Relation = MofuReference<${r.row}, ${r.related}, ${type(r.id, 1)}>(${sw(r.sql)}, column: ${r.column}, key: ${r.index}, source: table, target: ${modelType(r.target)}.table)`,
  )
}

export function kotlinRelations(t: TableIR, tables: TableIR[]) {
  return relations(t, tables).map(
    (r) =>
      `    val ${member(r.name)}Relation get() = MofuReference<${r.row}, ${r.related}, ${type(r.id, 2)}>(${kt(r.sql)}, ${r.column}, ${r.index}, this, ${modelType(r.target)}, ${codec(r.id)})`,
  )
}

export function rustRelations(t: TableIR, tables: TableIR[]) {
  return relations(t, tables).map(
    (r) =>
      `    pub const ${upper(r.name)}_RELATION: mofu_sync::Reference<Row, super::${rustMember(r.target)}::Row, ${type(r.id, 3)}> = mofu_sync::Reference::new(${sw(r.sql)}, ${r.column}, ${r.index}, TABLE, super::${rustMember(r.target)}::TABLE);`,
  )
}
