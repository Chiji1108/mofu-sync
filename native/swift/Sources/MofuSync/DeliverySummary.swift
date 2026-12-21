import Foundation

/// Pending writes and unresolved decisions are independent. A refused file
/// stays visible here until the app discards its local copy.
public struct ActorDelivery: Equatable, Sendable {
  public let kind: String
  public let id: String
  public let writes: Int64
  public let uploads: Int64
  public let failures: Int64
  public let rejectedUploads: Int64
  public var needsSync: Bool { writes > 0 || uploads > 0 }

  public static func == (a: Self, b: Self) -> Bool {
    a.kind.utf8.elementsEqual(b.kind.utf8) && a.id.utf8.elementsEqual(b.id.utf8)
      && a.writes == b.writes && a.uploads == b.uploads && a.failures == b.failures
      && a.rejectedUploads == b.rejectedUploads
  }
}

public struct MofuDelivery: Equatable, Sendable {
  public let actors: [ActorDelivery]
  public static let empty = Self(actors: [])
  public var writes: Int64 { actors.reduce(0) { $0 + $1.writes } }
  public var uploads: Int64 { actors.reduce(0) { $0 + $1.uploads } }
  public var failures: Int64 { actors.reduce(0) { $0 + $1.failures } }
  public var rejectedUploads: Int64 { actors.reduce(0) { $0 + $1.rejectedUploads } }
  public var needsSync: Bool { actors.contains(where: \.needsSync) }
}

/// Observe on a database for every actor in the account, or on a scope
/// to see just that actor. An empty result is independent of connectivity.
public struct MofuDeliveryRequest: MofuRequest {
  public init() {}
  public func fetch(_ db: MofuReader) throws -> MofuDelivery {
    guard try db.hasSyncStorage() else { return .empty }
    let name: SQLValue = db.scope.map { .text($0.kind.name + "/" + $0.id) } ?? .null
    let actors = try db.sql(Scripts.shared.get()["delivery"][0], [name]).map { row in
      try ActorDelivery(
        kind: row.decode(0), id: row.decode(1), writes: row.decode(2), uploads: row.decode(3),
        failures: row.decode(4), rejectedUploads: row.decode(5))
    }
    return MofuDelivery(actors: actors)
  }
}

public struct MofuSyncAttempt: Sendable {
  public let actor: ActorDelivery
  public let error: (any Error)?
}

extension MofuClient {
  /// Make one pass per actor with work at entry. A denied actor cannot
  /// prevent a later one from syncing. Inspect each attempt for errors
  /// and the delivery request for updated counts and refusals.
  public func syncPending() async throws -> [MofuSyncAttempt] {
    let queued = try await db.fetch(MofuDeliveryRequest())
    var attempts: [MofuSyncAttempt] = []
    for item in queued.actors where item.needsSync {
      try Task.checkCancellation()
      do {
        try await actor(MofuActor(item.kind), item.id).sync()
        attempts.append(MofuSyncAttempt(actor: item, error: nil))
      } catch {
        try Task.checkCancellation()
        attempts.append(MofuSyncAttempt(actor: item, error: error))
      }
    }
    return attempts
  }
}
