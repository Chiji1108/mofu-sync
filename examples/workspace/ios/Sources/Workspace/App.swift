import Foundation
import MofuSync

/// One database and credential provider per signed-in account. Reuse this
/// object when switching workspaces. The caller owns sign-in and Keychain.
public struct WorkspaceSession: Sendable {
  public let db: MofuDatabase
  public let client: MofuClient
  public let person: SyncedActor
  public let identity: String

  public init(origin: URL, identity: String, file: URL?, login: @escaping TokenProvider) throws {
    let token = try SyncToken(endpoint: origin.appending(path: "api/mofu/token"), identity: identity, credential: login)
    self.identity = identity
    db = try MofuDatabase(schema: Sync.schema, file: file, identity: identity)
    client = try MofuClient(database: db, server: origin.appending(path: "sync"), token: token.provider)
    person = try client.actor(Sync.person, identity)
  }

  public func refresh(workspace id: String) async throws {
    let workspace = try client.workspace(id)
    async let profile: Void = person.sync()
    try await workspace.sync()
    try await profile
  }

  public func messages(workspace: String, channel: String) throws -> MofuRows<MessagesRow> {
    try db.workspace(workspace).from(Messages.table)
      .where(Messages.channelId.eq(channel))
      .orderBy(Messages.table.byArrival(), Messages.id.asc)
  }

  public func loadNewest(workspace: String, channel: String) async throws {
    try await client.workspace(workspace).partition(Messages.table, .text(channel)).loadNewest()
  }

  public func send(_ body: String, workspace: String, channel: String) async throws {
    try await db.workspace(workspace).insertMessages(
      id: UUID().uuidString, channelId: channel, author: identity, body: body)
  }
}
