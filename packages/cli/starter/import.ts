import { open } from './generated/mofu.ts'

// Try the imported schema without changing the source file. After
// reviewing the baseline, test open() on a backup of your existing file.
await using db = await open(':memory:')
const tables = await db.sql("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name")
console.table(tables.filter(row => !/^(sqlite_|_?mofu_)/i.test(String(row.name))))
