import Foundation
import MofuSwiftUI
import MofuSync
import NotesSchema
import Testing

@Test @MainActor
func bindingSavesOnlyTouchedFieldsAndDetectsConflicts() async throws {
  let db = try MofuDatabase(schema: Sync.schema)
  let own = try db.notebook("one")
  try await own.insert(NotesRow(id: "n", title: "Original"), into: Notes.table)
  let query = own.from(Notes.table).where(Notes.id.eq("n"))
  let note = try #require(try await query.first())
  let draft = MofuDraft(note, in: Notes.table, scope: own)
  let title = draft.binding(\.title)
  title.wrappedValue = "Edited"
  #expect(draft.hasChanges)
  try await query.update(Notes.starred.set(true))
  try await draft.save()
  let updated = try #require(try await query.first())
  #expect(updated.title == "Edited")
  #expect(updated.starred)
  #expect(updated == draft.value)
  #expect(!draft.hasChanges)
  title.wrappedValue = "Here"
  draft.value.draft = "private"
  try await query.update(Notes.title.set("Elsewhere"))
  await #expect(throws: MofuEditError.conflict(columns: ["title"])) { try await draft.save() }
  #expect(draft.error as? MofuEditError == .conflict(columns: ["title"]))
  #expect(try await query.first()?.title == "Elsewhere")
  #expect(try await query.first()?.draft == nil)
  #expect(draft.value.title == "Here")
  let latest = try #require(try await query.first())
  await draft.reset(to: latest)
  #expect(!draft.hasChanges)
  #expect(draft.error == nil)
  draft.value.id = "different"
  await #expect(throws: MofuEditError.immutable(columns: ["id"])) { try await draft.save() }
  draft.cancel()
  #expect(draft.value == latest)
  title.wrappedValue = "Same"
  try await query.update(Notes.title.set("Same"))
  let edits = try await db.read("SELECT seq FROM mofu_client")
  try await draft.save()
  #expect(try await db.read("SELECT seq FROM mofu_client") == edits)
  try await query.delete()
  draft.value.title = "Edit to a deleted row"
  await #expect(throws: MofuEditError.missing) { try await draft.save() }
  #expect(try await query.first() == nil)
}

@Test @MainActor
func cancelStopsDebouncedSaveAndScopesCannotCross() async throws {
  let db = try MofuDatabase(schema: Sync.schema)
  let scope = try db.notebook("one")
  try await scope.insert(NotesRow(id: "n", title: "Original"), into: Notes.table)
  let query = scope.from(Notes.table).where(Notes.id.eq("n"))
  let row = try #require(try await query.first())
  let draft = MofuDraft(row, in: Notes.table, scope: scope, autosave: .milliseconds(30))
  draft.value.title = "Canceled"
  draft.cancel()
  try await Task.sleep(for: .milliseconds(80))
  #expect(try await query.first() == row)
  draft.value.title = "X"
  draft.value.title = "Done"
  for _ in 0..<100 where draft.hasChanges || draft.isSaving { try await Task.sleep(for: .milliseconds(10)) }
  #expect(try await query.first()?.title == "Done")
  #expect(!draft.hasChanges)
  let another = MofuDraft(row, in: Notes.table, scope: try db.notebook("other"))
  another.value.starred = true
  await #expect(throws: MofuError.self) { try await another.save() }
  #expect(try await query.first()?.starred == false)
}

@Test
func canonicalUnicodeEquivalenceDoesNotConflateActorOrAccountIDs() async throws {
  let a = "\u{00e9}"
  let b = "e\u{0301}"
  #expect(a == b)
  #expect(SQLValue.text(a) != SQLValue.text(b))
  let file = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
  defer {
    for suffix in ["", "-wal", "-shm", ".mofu-replica"] { try? FileManager.default.removeItem(atPath: file.path + suffix) }
  }
  let db = try MofuDatabase(schema: Sync.schema, file: file, identity: a)
  let url = try #require(URL(string: "https://example.invalid/sync"))
  let client = try MofuClient(database: db, server: url) { nil }
  let first = try client.notebook(a)
  let second = try client.notebook(b)
  #expect(first.actor !== second.actor)
  try await first.insert(NotesRow(id: a, title: "one"), into: Notes.table)
  try await second.insert(NotesRow(id: b, title: "two"), into: Notes.table)
  #expect(try await first.from(Notes.table).first()?.title == "one")
  #expect(try await second.from(Notes.table).first()?.title == "two")
  #expect(throws: MofuError.differentAccount) { try MofuDatabase(shared: file, schema: Sync.schema, identity: b) }
}
