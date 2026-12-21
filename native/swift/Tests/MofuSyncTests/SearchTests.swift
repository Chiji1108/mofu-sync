import Foundation
import MofuSync
import NotesSchema
import Testing

@Test(.timeLimit(.minutes(1))) func fullTextSearchReopensAndTracksExternalChanges() async throws {
  let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
  try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
  defer { try? FileManager.default.removeItem(at: folder) }
  let file = folder.appendingPathComponent("search.sqlite")
  let writer = try MofuDatabase(schema: Sync.schema, file: file)
  let home = try writer.notebook("home")
  try await home.insertNotes(id: "one", title: "東京駅前", draft: "🦊A")
  try await writer.notebook("work").insertNotes(id: "other", title: "東京駅")
  let reader = try MofuDatabase(schema: Sync.schema, file: file)
  let mine = try reader.notebook("home")
  let request = Notes.table.where(Notes.search("東京駅"))
  var stream = mine.watch(request).makeAsyncIterator()
  let original = try #require(try await stream.next())
  #expect(original.map(\.id) == ["one"])
  for term in ["東", "東京", "🦊a"] {
    #expect(try await mine.from(Notes.table).where(Notes.search(term)).count() == 1)
  }
  for term in ["", "東京駅\" OR \"", "\u{0}"] {
    #expect(try await mine.from(Notes.table).where(Notes.search(term)).count() == 0)
  }
  try await home.from(Notes.table).where(Notes.id.eq("one")).update(Notes.title.set("Tea"))
  #expect(try await stream.next()?.isEmpty == true)
  try await writer.execute("UPDATE notes SET draft='東京駅' WHERE id='one'")
  #expect(try await stream.next()?.first?.title == "Tea")
  try await home.from(Notes.table).where(Notes.id.eq("one")).delete()
  #expect(try await stream.next()?.isEmpty == true)
}
