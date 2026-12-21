import Foundation
import MofuRichText
import MofuSync
import Testing
import Workspace

private let env = ProcessInfo.processInfo.environment

@Test(.enabled(if: env["MOFU_WORKSPACE_URL"] != nil))
func workspace() async throws {
  let group = try #require(env["MOFU_WORKSPACE"])
  let me = try #require(env["MOFU_ACCOUNT"])
  let origin = try #require(URL(string: env["MOFU_WORKSPACE_URL"] ?? ""))
  let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
  try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: false)
  defer { try? FileManager.default.removeItem(at: folder) }
  let file = folder.appendingPathComponent("workspace.sqlite")
  let session = try WorkspaceSession(origin: origin, identity: me, file: file) { env["MOFU_LOGIN"] }
  try await session.refresh(workspace: group)
  let db = session.db
  let profile = try #require(try await db.from(Profiles.table).where(Profiles.id.eq(me)).first())
  #expect(profile.name == "Native")
  let channel = try #require(try await db.from(Channels.table).where(Channels.workspace.eq(group)).first())
  let task = TasksRow(
    workspace: group, id: "release", title: "Ship it", assignee: me, notes: try RichText("Swift"))
  try await db.insert(task, into: Tasks.table)
  let scope = try session.client.workspace(group)
  let bytes = Data(repeating: 83, count: 9 * 1024 * 1024)
  let reference = try await scope.atomic { tx in
    let ref = try tx.createAttachment(bytes, name: "swift.bin")
    try tx.insertMessages(id: "first", channelId: channel.id, author: me, body: "First")
    try tx.insertFiles(id: "swift", messageId: "first", kind: "file", file: ref)
    return ref
  }
  #expect(try await scope.localAttachment(reference) == bytes)
  #expect(try await scope.evictAttachment(reference) == false)
  #expect(try await db.workspace("other").localAttachment(reference) == nil)
  #expect(try await db.from(Tasks.table).where(Tasks.table.isPending).count() == 1)
  let actor = try session.client.actor(Sync.workspace, group)
  if env["MOFU_FILE_FAULT"] != nil {
    do {
      try await actor.sync()
      Issue.record("Expected lost second part receipt")
    } catch MofuError.unavailable(let reason) {
      #expect(reason.contains("503"))
    }
    #expect(try await scope.uploads().first?.sent == 8 * 1024 * 1024)
    let reopened = try WorkspaceSession(origin: origin, identity: me, file: file) { env["MOFU_LOGIN"] }
    try await reopened.client.workspace(group).sync()
  } else {
    try await actor.sync()
  }
  #expect(try await scope.uploads().isEmpty)
  #expect(try await scope.evictAttachment(reference))
  #expect(try await scope.download(reference, cache: true) == bytes)
  let reader = try MofuDatabase(shared: file, schema: Sync.schema, identity: me)
  #expect(try await reader.workspace(group).localAttachment(reference) == bytes)
  #expect(try await db.from(Tasks.table).where(Tasks.table.isPending).count() == 0)
  #expect(try await db.from(Tasks.table).where(Tasks.table.arrived(after: 0)).count() == 1)
  try await session.loadNewest(workspace: group, channel: channel.id)
  var updates = try session.messages(workspace: group, channel: channel.id).watch().makeAsyncIterator()
  #expect(try await updates.next()?.map(\.body) == ["First"])
  try await session.person.sync()
  #expect(try await db.from(MyTasks.table).first()?.title == "Ship it")
}

@Test
func offlineMessage() async throws {
  let session = try WorkspaceSession(origin: URL(string: "https://workspace.example")!, identity: "me", file: nil) { nil }
  try await session.send("Hello", workspace: "team", channel: "a")
  let q = try session.messages(workspace: "team", channel: "a")
  #expect(try await q.first()?.body == "Hello")
  #expect(try await session.db.from(Messages.table).where(Messages.table.isPending).count() == 1)
  #expect(try await session.messages(workspace: "team", channel: "b").count() == 0)
}
