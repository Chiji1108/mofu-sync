import Foundation
import MofuSync
import NotesSchema
import Testing

@Test func guardedReplicaRequiresExplicitRecoveryAndKeepsUnknownReceipts() async throws {
  let directory = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
  try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
  defer { try? FileManager.default.removeItem(at: directory) }
  let file = directory.appending(path: "notes.sqlite")
  let marker = file.appendingPathExtension("mofu-replica")
  let oldMarker = directory.appending(path: "original")
  let id = "SELECT client FROM mofu_client"
  let before: [MofuRow]
  let attachment: MofuAttachment
  do {
    let db = try MofuDatabase(schema: Sync.schema, file: file, identity: "me")
    try await db.notebook("one").insertNotes(id: "a", title: "Receipt one", views: 1)
    try await db.notebook("two").insertNotes(id: "b", title: "Receipt two")
    try await db.insert(PreferencesRow(id: 4, value: "only here"), into: Preferences.table)
    attachment = try await db.notebook("files").write { try $0.createAttachment(Data([0, 255])) }
    before = try await db.read(id)
    #expect(try marker.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup == true)
    let widget = try MofuDatabase(shared: file, schema: Sync.schema, identity: "me")
    #expect(try await widget.read(id) == before)
  }
  try FileManager.default.moveItem(at: marker, to: oldMarker)
  #expect(throws: MofuError.replicaChanged) { try MofuDatabase(schema: Sync.schema, file: file) }
  #expect(throws: MofuError.replicaChanged) { try MofuDatabase(shared: file, schema: Sync.schema, readOnly: false) }
  #expect(!FileManager.default.fileExists(atPath: marker.path))
  let fromOriginal = try MofuDatabase(shared: file, schema: Sync.schema, markerFile: oldMarker)
  #expect(try await fromOriginal.read("SELECT seq FROM mofu_outbox").count == 2)

  try Data("unexpected".utf8).write(to: marker)
  #expect(throws: MofuError.self) { try MofuDatabase(schema: Sync.schema, file: file, recoverCopy: true) }
  #expect(try Data(contentsOf: marker) == Data("unexpected".utf8))
  try FileManager.default.removeItem(at: marker)
  #expect(throws: MofuError.differentAccount) {
    try MofuDatabase(schema: Sync.schema, file: file, identity: "other", recoverCopy: true)
  }
  let copy = try MofuDatabase(schema: Sync.schema, file: file, identity: "me", recoverCopy: true)
  let now = try await copy.read(id)
  #expect(now != before)
  #expect(try await copy.read("SELECT seq FROM mofu_outbox").isEmpty)
  #expect(try await copy.failures().map(\.failure) == [.unknown, .unknown])
  #expect(try await copy.from(Preferences.table).first()?.value == "only here")
  let files = try copy.notebook("files")
  #expect(try await files.uploads().first?.rejected == .restored)
  #expect(try await files.localAttachment(attachment) == Data([0, 255]))
  #expect(try await !copy.fetch(MofuDeliveryRequest()).needsSync)
  #expect(throws: MofuError.replicaChanged) { try MofuDatabase(schema: Sync.schema, file: file, markerFile: oldMarker) }
  try await copy.notebook("one").insertNotes(id: "new", title: "After restore")
  let reopened = try MofuDatabase(schema: Sync.schema, file: file, identity: "me", recoverCopy: true)
  #expect(try await reopened.read(id) == now)
  #expect(try await reopened.read("SELECT seq FROM mofu_outbox").count == 1)
  #expect(try await reopened.failures().count == 2)
}
