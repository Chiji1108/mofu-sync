// The proposed API of the SQLiteData client, as declarations. Nothing here
// is implemented: it is here so that the code on the site is checked by a
// compiler, and so that what cannot be said in types shows.

import Foundation
import SQLiteData

/// What Mofu is told of one synced table. The columns are the table's own.
public struct SyncedTable: Sendable {
  /// Rows that were in a table before it was first synced.
  public enum Existing: Sendable {
    /// They are sent to the sync actor, and merge with what it has.
    case keep
    /// They are removed, and the sync actor's are taken.
    case replace
  }

  /// - Parameters:
  ///   - actor: the column that holds the name of the sync actor a row belongs to.
  ///   - counters: columns held as counters: what is sent is how much was added.
  ///   - partition: the column that says which partition a row is in. It never changes.
  ///   - paged: held by the page: the newest rows, and older ones as the app asks.
  public static func table<T: Table>(
    _ table: T.Type,
    actor: PartialKeyPath<T.TableColumns>,
    counters: [PartialKeyPath<T.TableColumns>] = [],
    partition: PartialKeyPath<T.TableColumns>? = nil,
    paged: Bool = false,
    existing: Existing? = nil
  ) -> SyncedTable { fatalError() }

  /// A table whose rows each go with a row of another, named by the columns that hold its key.
  public static func table<T: Table, Parent: Table>(
    _ table: T.Type,
    actor: PartialKeyPath<T.TableColumns>,
    goesWith parent: Parent.Type,
    by: [PartialKeyPath<T.TableColumns>]
  ) -> SyncedTable { fatalError() }
}

/// A change of the app's that did not hold, and why.
public struct Told: Sendable {
  public enum Why: Sendable {
    /// The app's check on the server refused it, with its reason; or a column's rule did.
    case rejected(String)
    /// The row was deleted, or made again, before the change arrived.
    case gone
    /// The database was put back from a copy; whether the change was applied is not known.
    case removed
  }
  public var actor: String
  public var table: String
  public var why: Why
}

public enum Status: Sendable {
  /// Not connected. Changes are kept and sent later.
  case offline
  /// Connected, with changes still to send or to receive.
  case syncing
  /// Nothing to send, and everything received.
  case synced
  /// The server no longer takes this app's schema: the app must be updated.
  case updateNeeded
  /// The person may not connect to this sync actor, or it has ended.
  case refused
}

/// How much of a partition this device holds.
public struct Held: Sendable {
  /// Every row from the first is held: there is nothing older to ask for.
  public var fromTheFirst: Bool
}

public final class Mofu: Sendable {
  /// The database is the app's own, already open and migrated. Mofu's
  /// tables and triggers are made to match the app's tables here.
  public init(
    for database: any DatabaseWriter,
    server: URL,
    schema: Int,
    token: @escaping @Sendable () async -> String?,
    tables: [SyncedTable]
  ) throws { fatalError() }

  /// Begin holding a sync actor. Its rows arrive in the app's tables.
  public func open(_ actor: String) async throws -> Actor { fatalError() }
  /// Stop holding it. Its rows are removed from this device; nothing is deleted on the server.
  public func close(_ actor: String) async throws { fatalError() }
  /// Changes that did not hold. The rows are already as the server has them.
  public var told: AsyncStream<Told> { fatalError() }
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
