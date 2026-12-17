import MofuSQLiteData
import SQLiteData
import SwiftUI

struct ChannelView: View {
  // Reading is the app's own, through SQLiteData, as before: in the order the
  // messages reached the server, and last what it has not confirmed.
  @FetchAll(Message.none) var messages
  // Those with a change the server has not answered.
  @FetchAll(Message.where { $0.isPending(in: $0.workspace) }) var waiting
  @FetchAll(File.all) var files
  @Dependency(\.defaultDatabase) var database
  let workspace: SyncedActor
  let channel: Partition
  let channelID: String

  init(workspace id: String, channel channelID: String) {
    @Dependency(\.defaultMofu) var mofu
    workspace = mofu.actor(Sync.workspace, id)
    channel = workspace.partition(Message.self, channelID)
    self.channelID = channelID
    _messages = FetchAll(
      Message
        .where { $0.channelID.eq(channelID) }
        .order { $0.arrival(in: $0.workspace).asc(nulls: .last) }
    )
  }

  var body: some View {
    List {
      ConnectionLine(workspace: workspace)
      if channel.ranges.current.first?.hasOlder == true {
        // It fails only where Mofu has stopped trying, and `ConnectionLine` says so already.
        Button("Older") { SwiftUI.Task { try? await channel.loadOlder() } }
      }
      // What is here is shown, whatever else is so. Only where there is nothing is it said why.
      if messages.isEmpty, $messages.loadError == nil, !$messages.isLoading {
        switch channel.status.current {
        case .loading: ProgressView()
        case .ready: Text("No messages yet")
        case .unavailable: Text("These messages are not on this iPhone yet")
        }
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
    // For as long as the view is there.
    .task { await channel.hold() }
  }

  func send(_ body: String) {
    // An ordinary write. A trigger records it in the same transaction, and
    // Mofu sends it when it can. Nothing of Mofu's is called.
    try? database.write { db in
      try Message.insert {
        Message(
          id: UUID().uuidString,
          workspace: workspace.id,
          channelID: channelID,
          author: "bob",
          body: body
        )
      }
      .execute(db)
    }
  }
}

struct ConnectionLine: View {
  let workspace: SyncedActor

  var body: some View {
    switch workspace.connection.current {
    case .synced: EmptyView()
    case .connecting: Text("Connecting")
    case .syncing: Text("Syncing")
    case .offline: Text("Offline: your changes are kept")
    case .incompatible:
      Text("This version of the app cannot sync")
      Link("Update the app", destination: URL(string: "https://apps.apple.com/app/id0000000000")!)
    case .unauthenticated: Text("Sign in again to sync")
    case .noAccess: Text("You no longer have access to this workspace")
    case .deleted: Text("This workspace was deleted")
    case .removed: Text("This workspace was removed from this iPhone")
    }
  }
}

func listen(_ mofu: Mofu) async {
  // An operation that was not applied. The row is already as the server has it;
  // this is for telling the person.
  for await change in mofu.failedChanges {
    switch change.failure {
    case .rejected(let reason): print("\(change.table) was not saved: \(reason)")
    case .rowDeleted: print("\(change.table) was deleted before your change arrived")
    case .unknown: print("a change to \(change.table) may not have been saved")
    case .notSent: print("a change to \(change.table) was not sent, and will not be")
    }
  }
}
