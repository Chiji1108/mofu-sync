import type { SchemaIR } from '@mofu-sync/definition/schema'
import { member, modelType, rustMember, top, upper } from '../src/names.ts'

/** Choose one concrete query the compiler can check. Prefer a detected
 * relationship so a first read also shows the application's join API. */
export function samples(schema: SchemaIR) {
  const table = schema.tables.find(t => t.columns.some(c => c.references)) ?? schema.tables[0]!
  const column = table.columns.find(c => c.references)
  const ts = top(table.name)
  const model = modelType(table.name)
  const rust = 'generated::' + rustMember(table.name)
  const link = column && member(column.name) + 'Relation'
  return {
    'main.ts': [
      'const sample = await db.from(model.' + ts + ').limit(20)' +
        (column ? '.include(model.relations.' + ts + '.' + member(column.name) + ')' : '') + '.all()',
      "console.log('Sample rows', sample.length)",
      ...(column ? [`console.log('Related rows', sample.filter(item => item.related.state === 'loaded').length)`] : []),
    ],
    'swift/main.swift': [
      'let sample = try await db.from(' + model + '.table).limit(20)' +
        (link ? '.include(' + model + '.' + link + ')' : '') + '.all()',
      'print("Sample rows", sample.count)',
      ...(column ? [
        'let linked = sample.filter { item in',
        '  if case .loaded = item.related { return true }',
        '  return false',
        '}',
        'print("Related rows", linked.count)',
      ] : []),
    ],
    'kotlin/Main.kt': [
      '        val sample = db.from(app.generated.' + model + ').limit(20)' +
        (link ? '.include(app.generated.' + model + '.' + link + ')' : '') + '.all()',
      '        println("Sample rows " + sample.size)',
      ...(column ? ['        println("Related rows " + sample.count { it.related is dev.mofusync.Related.Loaded })'] : []),
    ],
    'rust/main.rs': [
      '    let sample = db.from(' + rust + '::TABLE).limit(20)' +
        (column ? '.include(' + rust + '::' + upper(column.name) + '_RELATION)' : '') + '.all()?;',
      '    println!("Sample rows {}", sample.len());',
      ...(column ? [
        '    let linked = sample.iter().filter(|item| matches!(item.related, mofu_sync::Related::Loaded(_)));',
        '    println!("Related rows {}", linked.count());',
      ] : []),
    ],
  }
}
