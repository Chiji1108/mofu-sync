import AppIntents
import Foundation
import MofuSync
import WidgetKit

enum Notebook {
  static let widgetKind = "MofuNotes"
  static var file: URL {
    get throws { try MofuDatabase.file(inAppGroup: "group.dev.mofusync.demo.notes") }
  }

  static func welcome(in db: MofuDatabase) -> MofuRows<NotesRow> {
    db.from(Notes.table).where(Notes.id.eq("welcome"))
  }

  static func widgetNote() async throws -> NotesRow? {
    let db = try MofuDatabase(shared: file, schema: Sync.schema, identity: "demo")
    return try await welcome(in: db).first()
  }
}

struct NoteEntry: TimelineEntry {
  let date = Date()
  var note: NotesRow?

  static func current() async -> Self {
    Self(note: try? await Notebook.widgetNote())
  }

  func timeline() -> Timeline<Self> {
    // The app requests a reload for committed changes. A locked file can
    // become readable without a commit, so also request a later attempt.
    let policy: TimelineReloadPolicy = note == nil ? .after(date.addingTimeInterval(15 * 60)) : .never
    return Timeline(entries: [self], policy: policy)
  }
}

struct Count: AppIntent {
  static let title: LocalizedStringResource = "Count a visit"
  static let isDiscoverable = false

  func perform() async throws -> some IntentResult {
    let db = try MofuDatabase(shared: Notebook.file, schema: Sync.schema, identity: "demo", readOnly: false)
    try await Notebook.welcome(in: db).update(Notes.views.add(1))
    return .result()
  }
}
