import AppModels
import MofuSync

// Recreate the imported schema in memory. The original stays in place.
let db = try MofuDatabase(schema: Sync.schema)
let tables = try await db.read("""
  SELECT name FROM sqlite_schema WHERE type = 'table'
  AND name NOT GLOB 'sqlite_*' AND name NOT GLOB 'mofu_*' AND name NOT GLOB '_mofu_*'
  ORDER BY name
  """)
for table in tables {
  let name: String = try table.decode(0)
  print(name)
}
