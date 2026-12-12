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
        schema: 1,
        token: sessionToken,
        tables: [
          .table(Task.self, actor: \.workspace, counters: [\.votes]),
          .table(Message.self, actor: \.workspace, partition: \.channelID, paged: true),
          .table(Reaction.self, actor: \.workspace, goesWith: Message.self, by: [\.messageID]),
        ]
      )
    }
  }

  var body: some Scene {
    WindowGroup { ChannelView() }
  }
}
