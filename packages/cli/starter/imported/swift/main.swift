import AppModels
import Foundation
import MofuSync

// pnpm preview supplies a temporary SQLite backup. pnpm swift uses memory.
let snapshot = ProcessInfo.processInfo.environment["MOFU_PREVIEW_SNAPSHOT"].map { URL(fileURLWithPath: $0) }
let db = try MofuDatabase(schema: Sync.schema, file: snapshot)
let tables = try await db.read("""
  SELECT name FROM sqlite_schema WHERE type = 'table'
  AND name NOT GLOB 'sqlite_*' AND name NOT GLOB 'mofu_*' AND name NOT GLOB '_mofu_*'
  ORDER BY name
  """)
for table in tables {
  let name: String = try table.decode(0)
  print(name)
}

// sample
