// The proposed API of the SQLiteData client, as declarations. Nothing here
// is implemented: it is here so that the code on the site is checked by a
// compiler, and so that what cannot be said in types shows.

import Foundation
import Observation
import SQLiteData
import StructuredQueriesCore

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
  /// `attachment`: the column holds a reference to bytes kept outside the row.
  public init(_ name: String, _ type: ColumnType, nullable: Bool, representation: Representation, attachment: Bool = false) { fatalError() }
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

/// A definition, and the app's tables that hold its rows. Each has one column more, named as the definition's actor is.
public struct SyncedTables: Sendable {
  public init(_ definition: Definition, _ tables: any Table.Type...) { fatalError() }
}

/// A value that changes: `current` is observed by a view that reads it, and `for await` gives it now and on each change.
@Observable public final class Live<Value: Sendable>: AsyncSequence, @unchecked Sendable {
  public var current: Value { fatalError() }
  public func makeAsyncIterator() -> AsyncStream<Value>.Iterator { fatalError() }
  init() {}
}

/// What an attachment column holds: bytes kept outside the row, named. Mofu makes one from a
/// file, and the app writes it like any value (`@Column(as: Reference.JSONRepresentation?.self)`).
public struct Reference: Codable, Hashable, Sendable {
  /// The attachment id: 32 hex digits, made on the device.
  public var id: String
  /// The number of bytes.
  public var size: Int64
  /// The media type, as the device said it.
  public var type: String
  public var name: String?
  /// The app's own part, read as the type it was written from: a width, a duration.
  public func meta<A: Decodable>(_ type: A.Type) -> A? { fatalError() }
  public init(from decoder: any Decoder) throws { fatalError() }
  public func encode(to encoder: any Encoder) throws { fatalError() }
}

/// Where the bytes of a reference are, for this device.
public enum AttachmentLocation: Sendable {
  /// Here, and whole.
  case device(URL)
  /// On the server, at a URL that does not change. The request carries what says who is asking.
  case server(URLRequest)
  /// The device that made it has not sent its bytes yet.
  case pending
  /// Released, or not this person's to read.
  case unavailable
}

/// An attachment this device made, on its way to the server.
public struct Upload: Sendable {
  public enum Rejected: Sendable { case tooLarge, idTaken }
  /// The attachment id.
  public var id: String
  public var size: Int64
  /// The bytes storage has taken.
  public var sent: Int64
  /// The server will not take it. The write that references it comes back rejected.
  public var rejected: Rejected?
}

/// Where this device keeps the bytes of attachments, and the most room they may take. One not
/// yet stored on the server, or that a write still to send references, is never removed.
public struct AttachmentFiles: Sendable {
  public init(directory: URL, maxBytes: Int64? = nil) { fatalError() }
}

/// A change the server did not apply. The row is already as the server has it.
public struct FailedChange: Sendable {
  public enum Failure: Sendable {
    case rejected(String)
    case rowDeleted
    /// It may have been applied.
    case unknown
    /// It was not applied, and will not be.
    case notSent
  }
  public enum Change: Sendable { case insert, update, delete }
  public var id: Int64
  public var actor: (kind: String, id: String)
  public var table: String
  public var change: Change
  public var failure: Failure
  /// What was written to a column, where the change is one of this table's and wrote it.
  public func value<T: Table, V>(_ column: KeyPath<T.TableColumns, TableColumn<T, V>>) -> V.QueryOutput? { fatalError() }
}

/// Whether what is asked of is here. `ready`: it is, and nothing there is nothing to show. `loading`: it is coming.
/// `unavailable`: it is not here and cannot come now; the actor's `connection` says why.
public enum Status: Sendable { case loading, ready, unavailable }

/// How this device stands with a sync actor.
public enum Connection: Sendable {
  /// Not tried yet, or being tried.
  case connecting
  /// Not connected. Changes are kept and sent later, and Mofu tries again.
  case offline
  /// Connected, with changes still to send or to receive.
  case syncing
  /// Nothing to send, and everything received.
  case synced
  /// The server does not take this app's sync contract: the app must be updated, or the server is mid-deploy.
  /// Changes are kept, and Mofu tries again.
  case incompatible
  /// Nobody is signed in at the server, or another than the database's. With this and the three that follow Mofu has stopped trying by
  /// itself: nothing is tried again until the app calls `retry()`, and the rows, the changes and the files are kept.
  case unauthenticated
  /// The person may not connect to this sync actor.
  case noAccess
  /// The sync actor is no more.
  case deleted
  /// The app took it off this device.
  case removed
}

/// What was waited for will not come: Mofu has stopped trying to reach the sync actor. What was brought in before it stays.
public struct UnavailableError: Error, Sendable {
  public enum Reason: Sendable { case unauthenticated, noAccess, deleted, removed }
  public let reason: Reason
}

/// Rows of a partition that this device holds with none missing between them: those whose arrival is greater than `after`,
/// and no greater than `through`.
public struct HeldRange: Sendable, Equatable {
  public var after: Int64
  /// Nil where the newest row is held: new rows join this range as they come.
  public var through: Int64?
  public var hasOlder: Bool
  public var hasNewer: Bool
}

/// Letting go of a sync actor would lose what only this device has. Nothing was changed.
public struct PendingChangesError: Error, Sendable {
  /// A change the actor has not answered, sent or not. `waitForPendingWrites` waits for it.
  public let writes: Bool
  /// A file the server is not known to have: on its way, or refused, for which no wait helps. `uploads`
  /// says which.
  public let uploads: Bool
}

public final class Mofu: Sendable {
  /// Who is signed in is `identity`, as the server names them. `migrate` is the app's own, run where Mofu's triggers are off.
  public init(
    for database: any DatabaseWriter,
    migrate: ((any DatabaseWriter) throws -> Void)? = nil,
    identity: String,
    server: URL,
    token: @escaping @Sendable () async -> String?,
    tables: [SyncedTables],
    attachments: AttachmentFiles? = nil
  ) throws { fatalError() }

  /// A sync actor. This alone connects to nothing and stores nothing.
  public func actor(_ definition: Definition, _ id: String) -> SyncedActor { fatalError() }
  public var failedChanges: AsyncStream<FailedChange> { fatalError() }
  public var pending: Live<Set<String>> { fatalError() }
  /// Another process wrote to the database (a widget, an extension): send what it recorded.
  public func sendWritesOfOtherProcesses() { fatalError() }
}

public final class SyncedActor: Sendable {
  public let id: String
  init() { fatalError() }
  /// Stay connected, until the task is cancelled.
  public func hold() async { fatalError() }
  /// Try again now: where Mofu has stopped, or rather than wait for its next try.
  public func retry() { fatalError() }
  /// Of the tables that are held whole.
  public var status: Live<Status> { fatalError() }
  public var connection: Live<Connection> { fatalError() }
  public func partition<T: Table>(_ table: T.Type, _ value: String) -> Partition { fatalError() }
  /// It waits, and throws, as the loads of a `Partition` do.
  public func loadRows<T: PrimaryKeyedTable>(_ table: T.Type, _ keys: [T.PrimaryKey.QueryOutput]) async throws { fatalError() }
  /// Until the actor has answered everything written up to the call. It waits, and throws, as the loads of a `Partition` do.
  public func waitForPendingWrites() async throws { fatalError() }
  /// Throws `PendingChangesError`, and changes nothing, where something is only on this device.
  public func removeFromDevice(discardChanges: Bool = false) async throws { fatalError() }
  public var attachments: Attachments { fatalError() }
}

public final class Attachments: Sendable {
  init() { fatalError() }
  public func create(from file: URL, type: String, name: String? = nil, meta: (any Encodable & Sendable)? = nil) async throws -> Reference { fatalError() }
  public func location(_ reference: Reference) -> Live<AttachmentLocation?> { fatalError() }
  public func download(_ reference: Reference) async throws -> URL { fatalError() }
  public var uploads: Live<[Upload]> { fatalError() }
}

/// One partition of a table, in one sync actor. Naming it does nothing.
///
/// Each `load…` ends once the rows are in the app's table, and holds the partition until then. Where what it asks for is here already,
/// it ends at once, connected or not. While Mofu itself goes on trying (`connecting`, `offline`, `incompatible`) it waits, until the task
/// is cancelled. Where Mofu has stopped trying it throws `UnavailableError`.
public final class Partition: Sendable {
  init() { fatalError() }
  /// Keep it on this device and up to date, and its actor connected, until the task is cancelled.
  public func hold() async { fatalError() }
  public var status: Live<Status> { fatalError() }
  public func loadNewest() async throws { fatalError() }
  /// The page before `range`, or before the newest rows held where none is named.
  public func loadOlder(_ range: HeldRange? = nil) async throws { fatalError() }
  public func loadNewer(_ range: HeldRange) async throws { fatalError() }
  /// A page on each side of an arrival, and the newest page.
  public func loadAround(_ arrival: Int64) async throws { fatalError() }
  public var ranges: Live<[HeldRange]> { fatalError() }
}

extension PrimaryKeyedTableDefinition {
  /// The order in which rows reached the sync actor, for a query of the app's: to select, to order by, or
  /// to compare. `actor` is the column that holds the name of the row's sync actor. Null where the actor has not confirmed the row yet. It is for reading, and for tables that
  /// are synced.
  public func arrival(in actor: some QueryExpression<String>) -> some QueryExpression<Int?> {
    SQLQueryExpression("", as: Int?.self)
  }
}

extension PrimaryKeyedTableDefinition {
  /// Whether the app has written the row and the sync actor has not answered yet, for a query of the app's:
  /// to select, or to filter by. True from the write until the result arrives, sent or not. A row the app
  /// deleted is not in its table to ask of: `Mofu.pending` counts those too.
  public func isPending(in actor: some QueryExpression<String>) -> some QueryExpression<Bool> {
    SQLQueryExpression("", as: Bool.self)
  }
}

extension StructuredQueriesCore.TableDefinition {
  /// The same, of a table whose key SQLiteData does not know: its columns, in the key's order, without the
  /// actor's.
  public func arrival(in actor: some QueryExpression<String>, key: any QueryExpression...) -> some QueryExpression<Int?> {
    SQLQueryExpression("", as: Int?.self)
  }
  /// The same, of such a table.
  public func isPending(in actor: some QueryExpression<String>, key: any QueryExpression...) -> some QueryExpression<Bool> {
    SQLQueryExpression("", as: Bool.self)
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
