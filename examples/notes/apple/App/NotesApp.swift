import MofuSync
import SwiftUI
import WidgetKit

@main
struct NotesApp: App {
  var body: some Scene { WindowGroup { Content() } }
}

struct Content: View {
  @State private var note: NotesRow?
  @State private var problem: String?

  var body: some View {
    VStack(spacing: 20) {
      if let note {
        Text(note.title).font(.title)
        Button(intent: Count()) {
          Label("\(note.views)", systemImage: "plus.circle.fill")
        }
        .font(.largeTitle.bold())
        .buttonStyle(.borderedProminent)
        Text("Add the Notes widget to count from your Home Screen.")
          .foregroundStyle(.secondary)
      } else if problem == nil {
        ProgressView()
      }
      if let problem { Text(problem) }
    }
    .multilineTextAlignment(.center)
    .padding()
    .task {
      do {
        let db = try MofuDatabase(schema: Sync.schema, file: Notebook.file, identity: "demo")
        let query = Notebook.welcome(in: db)
        if try await query.first() == nil {
          try await db.insert(NotesRow(id: "welcome", title: "Visits", notebook: "home"), into: Notes.table)
        }
        #if DEBUG && targetEnvironment(simulator)
          if ProcessInfo.processInfo.environment["MOFU_TEST_SERVER"] != nil {
            try await verifyWidget(using: db)
          }
        #endif
        for try await rows in query.watch() {
          note = rows.first
          WidgetCenter.shared.reloadTimelines(ofKind: Notebook.widgetKind)
        }
      } catch {
        problem = error.localizedDescription
        #if DEBUG && targetEnvironment(simulator)
          try? "Failed: \(error)".write(
            to: .documentsDirectory.appending(path: "result.txt"), atomically: true, encoding: .utf8)
        #endif
      }
    }
  }
}
