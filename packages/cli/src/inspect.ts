import { DatabaseSync } from 'node:sqlite'
import { searchName } from './search.ts'

const quote = (name: string) => '"' + name.replaceAll('"', '""') + '"'

/** Only read schema metadata and aggregate counts. No project imports,
 * returned rows, actor names, operation bodies or rejection messages. */
export function inspect(path: string) {
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    db.exec('PRAGMA query_only = ON; PRAGMA trusted_schema = OFF; BEGIN')
    const rows = (sql: string) => db.prepare(sql).all()
    const count = (sql: string) => Number(db.prepare('SELECT count(*) AS n FROM main.' + sql).get()!.n)
    const catalog = rows('PRAGMA main.table_list')
    const regular = new Set(catalog.filter(t => t.type === 'table').map(t => String(t.name)))
    const virtual = new Set(catalog.filter(t => t.type === 'virtual').map(t => String(t.name)))
    // Native clients can bind an account while the replica is still
    // dormant. Only the first shared migration assigns a client id.
    const client = regular.has('mofu_client') &&
      (!regular.has('mofu_catalog') || count("mofu_client WHERE client = ''") !== 1)
    const installed = regular.has('mofu_migrations')
    // The two device formats share these table names and counts. Refuse
    // an incomplete catalog instead of reporting a misleading empty queue.
    if (client) {
      for (const name of ['mofu_actors', 'mofu_outbox', 'mofu_rows', 'mofu_partitions', 'mofu_outcomes', 'mofu_files']) {
        if (!regular.has(name)) throw new Error('Incomplete device catalog. Missing ' + name)
      }
    }
    const byTable = (table: string) => new Map(client
      ? rows('SELECT "table" AS t, count(*) AS n FROM main.' + table + ' GROUP BY "table"')
          .map(r => [String(r.t), Number(r.n)] as const)
      : [])
    const writes = byTable('mofu_outbox')
    const tracked = byTable('mofu_rows')
    const partitions = byTable('mofu_partitions')
    const tables = [...regular].filter(name => !/^(?:sqlite|_?mofu)_/i.test(name)).sort().map(name => {
      const table = quote(name)
      return {
        name,
        rows: count(table),
        key: rows('PRAGMA main.table_info(' + table + ')').filter(c => c.pk)
          .sort((a, b) => Number(a.pk) - Number(b.pk)).map(c => String(c.name)),
        indexes: rows('PRAGMA main.index_list(' + table + ')').filter(i => i.origin === 'c').map(i => String(i.name)).sort(),
        search: virtual.has(searchName(name)),
        ...(client && {
          tracked: tracked.get(name) ?? 0,
          partitions: partitions.get(name) ?? 0,
          pendingWrites: writes.get(name) ?? 0,
        }),
      }
    })
    return {
      userVersion: Number(rows('PRAGMA main.user_version')[0]!.user_version),
      tables,
      migrations: installed ? rows('SELECT name FROM main.mofu_migrations ORDER BY name').map(row => String(row.name)) : null,
      delivery: client ? {
        actors: count('mofu_actors'),
        pendingWrites: count('mofu_outbox'),
        pendingUploads: count("mofu_files WHERE made AND state = 'unsent'"),
        failures: count('mofu_outcomes'),
        rejectedUploads: count("mofu_files WHERE made AND state NOT IN ('unsent', 'stored')"),
      } : null,
    }
  } finally {
    db.close()
  }
}

export function describe({ userVersion, tables, migrations, delivery }: ReturnType<typeof inspect>) {
  const names = (values: string[]) => values.map(n => JSON.stringify(n)).join(', ')
  const lines = ['SQLite user_version ' + userVersion + ' · ' + tables.length + ' application tables']
  for (const table of tables) {
    lines.push(JSON.stringify(table.name) + ' · ' + table.rows + ' rows' + (table.search ? ' · FTS5' : ''))
    if (table.key.length) lines.push('  Key (' + names(table.key) + ')')
    if (table.indexes.length) lines.push('  Indexes ' + names(table.indexes))
    if (delivery) lines.push(`  ${table.tracked} tracked · ${table.partitions} partitions · ${table.pendingWrites} queued writes`)
  }
  lines.push(migrations ? 'Migrations ' + (names(migrations) || '(none)') : 'No Mofu migration history')
  if (delivery) {
    lines.push(`${delivery.actors} known actors · ${delivery.pendingWrites} queued writes · ${delivery.pendingUploads} queued uploads`)
    lines.push(`${delivery.failures} unresolved write failures · ${delivery.rejectedUploads} rejected uploads`)
  }
  return lines.join('\n')
}
