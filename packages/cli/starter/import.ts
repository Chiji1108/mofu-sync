import * as model from './generated/mofu.ts'

// pnpm preview supplies a temporary SQLite backup. pnpm start uses memory.
await using db = await model.open(process.env.MOFU_PREVIEW_SNAPSHOT ?? ':memory:')
const tables = await db.sql("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name")
console.table(tables.filter(row => !/^(sqlite_|_?mofu_)/i.test(String(row.name))))

// sample
