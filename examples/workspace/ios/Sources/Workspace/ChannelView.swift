import Foundation
import MofuSwiftUI
import MofuSync
import SwiftUI

/// One SQLite snapshot, including the ranges held on this device.
struct ChannelContents: MofuRequest {
  let channel: String
  let size: Int

  struct Value: Sendable, Equatable {
    let title: String
    let messages: MofuPage<MessagesRow>
    let pending: Int64
    static let empty = Value(title: "", messages: .empty, pending: 0)
  }

  func fetch(_ db: MofuReader) throws -> Value {
    let title = try db.first(Channels.table.where(Channels.id.eq(channel)))?.name
    let messages = try db.fetch(Messages.table.all.page(size: size, partition: .text(channel)))
    let pending = try db.count(Messages.table.where(Messages.channelId.eq(channel) && Messages.table.isPending))
    return Value(title: title ?? "", messages: messages, pending: pending)
  }
}

public struct ChannelView: View {
  let workspace: MofuScope
  let channel: String

  public init(session: WorkspaceSession, workspace: String, channel: String) throws {
    self.workspace = try session.client.workspace(workspace)
    self.channel = channel
  }

  public var body: some View {
    History(channel: channel)
      .mofu(workspace)
      .id(Data(channel.utf8))
      .id(workspace)
  }
}

private struct History: View {
  let channel: String
  @State private var size = 50
  var body: some View { Timeline(channel: channel, size: $size) }
}

private struct Timeline: View {
  @Environment(\.mofuScope) private var workspace
  @MofuSyncStatus private var connection
  @MofuQuery private var contents: ChannelContents.Value
  @State private var loadFailure: String?
  @State private var loadingOlder = false
  @Binding var size: Int
  let channel: String

  init(channel: String, size: Binding<Int>) {
    self.channel = channel
    _size = size
    _contents = MofuQuery(wrappedValue: .empty, ChannelContents(channel: channel, size: size.wrappedValue))
  }

  var body: some View {
    List {
      if $contents.isLoading { ProgressView() }
      if let error = $contents.error { Text(error.localizedDescription) }
      if connection == .offline { Text("Offline").foregroundStyle(.secondary) }
      if let loadFailure { Text(loadFailure).foregroundStyle(.secondary) }
      if contents.pending > 0 { Text("\(contents.pending) waiting to send") }
      if contents.messages.hasMoreLocal || contents.messages.ranges.last?.hasOlder == true {
        Button("Older messages") {
          if contents.messages.hasMoreLocal { size += 50 } else { loadingOlder = true }
        }
        .disabled(loadingOlder)
      }
      ForEach(contents.messages.rows.reversed(), id: \.id) { message in Text(message.body) }
    }
    .navigationTitle(contents.title)
    .task {
      do { try await workspace?.partition(Messages.table, .text(channel)).hold() } catch {
        if !Task.isCancelled { loadFailure = error.localizedDescription }
      }
    }
    .task(id: loadingOlder) {
      guard loadingOlder, let workspace else { return }
      defer { loadingOlder = false }
      do {
        try await workspace.partition(Messages.table, .text(channel)).loadOlder()
        size += 50
        loadFailure = nil
      } catch {
        if !Task.isCancelled { loadFailure = error.localizedDescription }
      }
    }
  }
}
