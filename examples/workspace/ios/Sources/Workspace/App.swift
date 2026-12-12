import Foundation
import MofuSQLiteData
import SQLiteData
import SwiftUI

func appDatabase() throws -> any DatabaseWriter {
  // The app opens its database and runs its migrations, as before.
  try DatabaseQueue()
}

func sessionToken() async -> String? { nil }

struct WorkspaceApp: App {
  init() {
    prepareDependencies {
      $0.defaultDatabase = try! appDatabase()
      $0.defaultMofu = try! Mofu(
        for: $0.defaultDatabase,
        server: URL(string: "https://workspace.example/sync")!,
        token: sessionToken,
        // What is synced, and how, is in the generated definition. The app
        // says which of its tables hold it, and the column for the actor.
        holds: [
          .holds(Sync.workspace, in: [Task.self, Message.self, Reaction.self], actor: "workspace")
        ]
      )
    }
  }

  var body: some Scene {
    WindowGroup { ChannelView() }
  }
}
