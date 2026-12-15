import MofuSQLiteData
import SQLiteData
import SwiftUI

struct ChannelView: View {
  // Reading is the app's own, through SQLiteData, as before: in the order the
  // messages reached the server, and last what it has not confirmed.
  @FetchAll(
    Message
      .where { $0.channelID.eq("development") }
      .order { $0.arrival(in: $0.workspace).asc(nulls: .last) }
  ) var messages
  // Those with a change the server has not answered.
  @FetchAll(Message.where { $0.pending(in: $0.workspace) }) var waiting
  @FetchAll(File.all) var files
  @Dependency(\.defaultDatabase) var database
  @Dependency(\.defaultMofu) var mofu
  @State var channel: Mofu.Partition?
  @State var atTheStart = false

  var body: some View {
    List {
      if !atTheStart {
        Button("Older") { older() }
      }
      ForEach(messages) { message in
        Text(message.body)
        if waiting.contains(where: { $0.id == message.id }) { Text("Not synced yet") }
        ForEach(files.filter { $0.messageID == message.id }) { file in
          FileView(row: file)
        }
      }
      Button("Send") { send("Let's ship v1!") }
    }
    .task { await open() }
  }

  func open() async {
    do {
      // Hold a workspace: its tasks arrive whole, its messages by the channel.
      let workspace = mofu.actor("workspaces/design-team")
      try await workspace.connect()
      let channel = workspace.partition(Message.self, "development")
      // The newest page now, and every new message from here on.
      atTheStart = try await channel.want().fromTheFirst
      self.channel = channel
    } catch {}
  }

  func older() {
    SwiftUI.Task {
      // The person scrolls up.
      guard let held = try? await channel?.older() else { return }
      atTheStart = held.fromTheFirst
    }
  }

  func send(_ body: String) {
    // An ordinary write. A trigger records it in the same transaction, and
    // Mofu sends it when it can. Nothing of Mofu's is called.
    try? database.write { db in
      try Message.insert {
        Message(
          id: UUID().uuidString,
          workspace: "workspaces/design-team",
          channelID: "development",
          author: "bob",
          body: body
        )
      }
      .execute(db)
    }
  }
}

func listen(_ mofu: Mofu) async {
  // An operation that was not applied. The row is already as the server has it;
  // this is for telling the person.
  for await op in mofu.outcomes {
    switch op.outcome {
    case .rejected(let reason): print("\(op.table) was not saved: \(reason)")
    case .gone: print("\(op.table) was deleted before your change arrived")
    case .removed: print("a change to \(op.table) may not have been saved")
    case .reset: print("a change to \(op.table) was not sent, and will not be")
    }
  }
}
