import AppModels
import Foundation
import MofuSync

let db = try MofuDatabase(schema: Sync.schema, file: URL(fileURLWithPath: "tasks-swift.sqlite"))
let now = Int64(Date().timeIntervalSince1970 * 1000)
let task = try await db.upsert(Todos.input(id: "a", title: "Buy tea", createdAt: now))
print(task.done)

let pending = db.from(Todos.table).where(Todos.done.eq(false)).orderBy(Todos.createdAt.asc)
for row in try await pending.all() {
  print(row.title)
}
