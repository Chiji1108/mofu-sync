import Foundation
import MofuSQLiteData
import SQLiteData
import SwiftUI

func appDatabase() throws -> any DatabaseWriter {
  // The app opens its database and runs its migrations, as before.
  try DatabaseQueue()
}

// Whoever is signed in. Each person has a database of their own, and files.
let me = "charlie"

func sessionToken() async -> String? { nil }

struct WorkspaceApp: App {
  init() {
    prepareDependencies {
      $0.defaultDatabase = try! appDatabase()
      $0.defaultMofu = try! Mofu(
        for: $0.defaultDatabase,
        identity: me,
        server: URL(string: "https://workspace.example/sync")!,
        token: sessionToken,
        tables: [SyncedTables(Sync.workspace, Task.self, Message.self, Reaction.self, File.self)],
        // Where this device keeps the bytes of photos, videos and documents.
        attachments: AttachmentFiles(directory: .applicationSupportDirectory.appending(path: "files-\(me)"))
      )
    }
  }

  var body: some Scene {
    WindowGroup { ChannelView(workspace: "design-team", channel: "development") }
  }
}
