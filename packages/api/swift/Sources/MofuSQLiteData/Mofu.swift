// The proposed API of the SQLiteData client, as declarations. Nothing here
// is implemented: it is here so that the code on the site is checked by a
// compiler, and so that what cannot be said in types shows.

import Foundation
import SQLiteData

/// One column of a synced table, and what is sent of a write to it.
public struct ColumnDefinition: Sendable {
  public enum ColumnType: Sendable { case integer, real, text, blob }
  /// How the sync actor resolves what is sent is the server's alone.
  public enum Representation: Sendable {
    /// The value written, and the version it was written on. Every write is sent.
    case value
    /// How much was added.
    case counter
    /// The elements added and removed.
    case set
    /// The keys set and removed.
    case map
    /// A merge payload of this format.
    case payload(format: String)
  }
  public init(_ name: String, _ type: ColumnType, nullable: Bool, representation: Representation) { fatalError() }
}

/// The row each row of a table follows, and the columns that hold its key.
public struct Follows: Sendable {
  public init(table: String, by: [String]) { fatalError() }
}

/// One synced table.
public struct TableDefinition: Sendable {
  public init(
    name: String,
    key: [String],
    columns: [ColumnDefinition],
    partitionBy: String? = nil,
    paged: Bool = false,
    follows: Follows? = nil
  ) { fatalError() }
}

/// A sync definition: what `mofu generate` writes. The app does not write one.
public struct Definition: Sendable {
  /// - Parameters:
  ///   - format: the form of this value. A client refuses one it was not built for.
  ///   - actor: the name of this kind of sync actor.
  ///   - digest: what the device says in hello, and the actor compares.
  public init(format: Int, actor: String, digest: String, tables: [TableDefinition]) { fatalError() }
}

/// One kind of sync actor a device holds, and where its rows are in the app's tables.
public struct Holds: Sendable {
  /// Rows that were in a table before it was first synced.
  public enum Existing: Sendable {
    /// They are sent to the sync actor, and merge with what it has.
    case keep
    /// They are removed, and the sync actor's are taken.
    case replace
  }

  /// - Parameters:
  ///   - definition: the generated definition.
  ///   - tables: the app's tables for it, found by their names. A table of
  ///     the definition that is not given is not held on this device.
  ///   - actor: the column, in each of those tables, that holds the name of
  ///     the sync actor a row belongs to.
  ///   - existing: by table name, what is done with rows that were there first.
  public static func holds(
    _ definition: Definition,
    in tables: [any Table.Type],
    actor: String,
    existing: [String: Existing] = [:]
  ) -> Holds { fatalError() }
}

/// The outcome of an operation of the app's, where it was not applied.
public struct OperationOutcome: Sendable {
  public enum Outcome: Sendable {
    /// The app's check on the server refused it, with its reason; or a column's resolution did.
    case rejected(String)
    /// The row was deleted, or made again, before the change arrived.
    case gone
    /// No result will come (after a restore, say); whether it was applied is not known.
    case removed
    /// Never sent, and it will not be: the sync actor was restored, or the app's sync contract changed what
    /// the operation means. The values are what it wrote, by column, to write again or not; nil for a delete.
    case reset([String: any Sendable]?)
  }
  public var actor: String
  public var table: String
  public var outcome: Outcome
}

public enum Status: Sendable {
  /// Not connected. Changes are kept and sent later.
  case offline
  /// Connected, with changes still to send or to receive.
  case syncing
  /// Nothing to send, and everything received.
  case synced
  /// The server does not take this app's sync contract: the app must be updated, or the server is mid-deploy.
  /// Changes are kept, and Mofu tries again.
  case incompatible
  /// The person may not connect to this sync actor, or it has ended.
  case refused
  /// This database's client id is not the one this installation is known by: the database may have
  /// come from a backup or from another device. Nothing is sent or received until the app calls
  /// `startAsNewClient()`.
  case clientUnconfirmed
}

/// How much of a partition this device holds.
public struct Held: Sendable {
  /// Every row from the first is held: there is nothing older to ask for.
  public var fromTheFirst: Bool
}

public final class Mofu: Sendable {
  /// The database is the app's own, already open and migrated. The app's
  /// tables are read as SQLite reports them and compared with the
  /// definitions; this throws with what differs. Then Mofu's tables and
  /// triggers are made to match.
  public init(
    for database: any DatabaseWriter,
    server: URL,
    token: @escaping @Sendable () async -> String?,
    holds: [Holds]
  ) throws { fatalError() }

  /// Begin holding a sync actor. Its rows arrive in the app's tables.
  public func open(_ actor: String) async throws -> Actor { fatalError() }
  /// Stop holding it. Its rows are removed from this device; nothing is deleted on the server.
  public func close(_ actor: String) async throws { fatalError() }
  /// The outcomes of operations that were not applied. The rows are already as the server has them.
  public var outcomes: AsyncStream<OperationOutcome> { fatalError() }
  /// Go on as a new client, where the status is `clientUnconfirmed`. The database takes a new client
  /// id, and every sync actor it holds is reset: what was not confirmed leaves the outbox and comes
  /// through `outcomes` as removed, since the database it came from may have sent it. Rows are kept,
  /// and each actor is then taken whole.
  public func startAsNewClient() async throws { fatalError() }
  /// A migration that drops a column, or rebuilds or drops a synced table. What it writes is not sent.
  public func migrate(_ migration: (Database) throws -> Void) throws { fatalError() }
  /// Another process wrote to the database (a widget, an extension): send what it recorded.
  public func look() { fatalError() }

  /// One sync actor this device holds.
  public final class Actor: Sendable {
    public var status: AsyncStream<Status> { fatalError() }
    /// One partition of a table.
    public func partition<T: Table>(_ table: T.Type, _ value: String) -> Partition { fatalError() }
    /// Rows by their keys, brought in over the socket and held from then on.
    public func fetch<T: Table>(_ table: T.Type, keys: [String]) async throws { fatalError() }
  }

  public final class Partition: Sendable {
    /// Take the newest page, and every new row from now on.
    @discardableResult public func want() async throws -> Held { fatalError() }
    /// Take the page before what is held.
    @discardableResult public func older() async throws -> Held { fatalError() }
    /// Stop receiving it, and remove its rows from this device.
    public func letGo() async throws { fatalError() }
  }
}

extension DependencyValues {
  /// The app's Mofu, set beside `defaultDatabase` when the app starts.
  public var defaultMofu: Mofu {
    get { self[MofuKey.self] }
    set { self[MofuKey.self] = newValue }
  }
}

private enum MofuKey: DependencyKey {
  static var liveValue: Mofu { fatalError("Set `defaultMofu` in `prepareDependencies` when the app starts.") }
}
