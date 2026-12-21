import type { Run } from '@mofu-sync/client'
import { adoptBaseline, existingDDL, type Bundle } from '@mofu-sync/definition/schema'

export async function migrate(sql: Run, bundle: Bundle) {
  await sql('CREATE TABLE IF NOT EXISTS mofu_migrations (name TEXT PRIMARY KEY NOT NULL, checksum TEXT NOT NULL)')
  const applied = await sql('SELECT * FROM mofu_migrations ORDER BY name')
  for (const [i, row] of applied.entries()) {
    const step = bundle.migrations[i]
    if (!step || step.name !== row.name || step.checksum !== row.checksum)
      throw new Error('Database has a newer or different migration at ' + row.name)
  }
  if (applied.length < bundle.migrations.length) {
    const drop = await sql("SELECT name FROM sqlite_schema WHERE type='trigger' AND name GLOB 'mofu_observe_*'")
    for (const row of drop) await sql('DROP TRIGGER "' + String(row.name).replaceAll('"', '""') + '"')
  }
  for (const step of bundle.migrations.slice(applied.length)) {
    const adopt = step.baseline && adoptBaseline(step.baseline, await sql(existingDDL))
    if (!adopt) for (const statement of step.statements) await sql(statement)
    await sql('INSERT INTO mofu_migrations(name,checksum) VALUES(?,?)', [step.name, step.checksum])
  }
}
