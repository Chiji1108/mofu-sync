// The proposed API of the SQLiteData client, as declarations. Nothing here
// is implemented: it is here so that the code on the site is checked by a
// compiler, and so that what cannot be said in types shows.

import Foundation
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
  public func app<A: Decodable>(_ type: A.Type) -> A? { fatalError() }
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
  case nowhere
}

/// An attachment this device made, on its way to the server.
public struct Upload: Sendable {
  public enum Refused: Sendable { case tooLarge, taken }
  /// The attachment id.
  public var id: String
  public var size: Int64
  /// The bytes storage has taken.
  public var sent: Int64
  /// The server will not take it. The write that references it comes back rejected.
  public var refused: Refused?
}

/// Where this device keeps the bytes of attachments, and the most room they may take. One not
/// yet stored on the server, or that a write still to send references, is never removed.
public struct AttachmentFiles: Sendable {
  public init(directory: URL, maxBytes: Int64? = nil) { fatalError() }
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
    /// Never sent, and it will not be: the sync actor was restored or let go of, or the app's sync contract changed what
    /// the operation means.
    case reset
  }
  public enum Change: Sendable { case insert, update, delete }
  /// Of this database alone, and never given again: of two that name one row, the greater is of the later write.
  public var id: Int64
  public var actor: String
  public var table: String
  /// The row's key, by column.
  public var key: [String: any Sendable]
  public var change: Change
  /// What it wrote, by column, and for a counter of an update what it added: to write again, or not. Nil for a delete.
  public var values: [String: any Sendable]?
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
  /// Nobody is signed in at the server, or another than the database's account. Like the two that follow it is what the server has
  /// said: nothing is tried again until the app calls `connect()`, and the rows, the changes and the files are kept.
  case unauthenticated
  /// The person may not connect to this sync actor.
  case refused
  /// The sync actor is no more.
  case ended
  /// This database's client id is not the one this installation is known by, or the server has applied
  /// changes it never sent: it may have come from a backup or from another device. Nothing is sent or received until the app calls
  /// `startAsNewClient()`.
  case clientUnconfirmed
}

/// Rows of a partition that this device holds with none missing between them: those whose arrival is greater than `after`,
/// and no greater than `through`.
public struct HeldRange: Sendable, Equatable {
  /// 0 where the first row of all is held: there is nothing older to ask for.
  public var after: Int64
  /// Nil where the newest row is held: new rows join this range as they come.
  public var through: Int64?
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
  /// The database is the app's own, already open and migrated. The app's
  /// tables are read as SQLite reports them and compared with the
  /// definitions; this throws with what differs. Then Mofu's tables and
  /// triggers are made to match.
  ///
  /// `account` is whose the database is: the person signed in, named as the app's Worker names them to the sync actor. The first
  /// one it is opened for has it from then on, and opening it for another throws before anything is read. Until someone is
  /// signed in the app uses its database without Mofu.
  public init(
    for database: any DatabaseWriter,
    account: String,
    server: URL,
    token: @escaping @Sendable () async -> String?,
    holds: [Holds],
    attachments: AttachmentFiles? = nil
  ) throws { fatalError() }

  /// A sync actor, by its name. This alone connects to nothing and stores nothing.
  public func actor(_ name: String) -> Actor { fatalError() }
  /// The outcomes of operations that were not applied. The rows are already as the server has them. Each is kept in the
  /// database until the next is asked for, as the end of a loop's body does: where the app is closed before, it is told again.
  public var outcomes: AsyncStream<OperationOutcome> { fatalError() }
  /// The sync actors this device has something for that they may not have, by name, those not connected too:
  /// a change of the app's they have not answered, of a row deleted or let go of as well, or a file not known
  /// to be stored (`uploads`). It is what `letGo` fails on. Empty, nothing is lost by signing out.
  public var pending: AsyncStream<Set<String>> { fatalError() }
  /// Go on as a new client, where the status is `clientUnconfirmed`. The database takes a new client
  /// id, and every sync actor it holds is reset: what was not confirmed leaves the outbox and comes
  /// through `outcomes` as removed, since the database it came from may have sent it. Rows are kept,
  /// and each actor is then taken whole.
  public func startAsNewClient() async throws { fatalError() }
  /// A migration that drops a column, or rebuilds or drops a synced table. What it writes is not sent.
  public func migrate(_ migration: (Database) throws -> Void) throws { fatalError() }
  /// Another process wrote to the database (a widget, an extension): send what it recorded.
  public func look() { fatalError() }

  /// One sync actor, as this device has it.
  public final class Actor: Sendable {
    /// Hold it, and stay connected to it: its rows arrive in the app's tables, and what the app writes
    /// there is sent. Connects again by itself after a connection is lost. It does not wait to be
    /// connected: `status` says.
    public func connect() async throws { fatalError() }
    /// Disconnect, and stay so. Its rows stay, and what the app writes to them is recorded, and sent
    /// once connected again.
    public func disconnect() async throws { fatalError() }
    /// Stop holding it. Its rows and files are removed from this device; nothing is deleted on the server.
    /// Where that would lose something, it throws `PendingChangesError` and changes nothing. With `discard` it
    /// goes on: the changes come through `outcomes`, `reset` where they were never sent and `removed` where
    /// they were and may have been applied, and the files are gone.
    public func letGo(discard: Bool = false) async throws { fatalError() }
    /// Wait until the actor has answered everything written on this device up to the call. What is written
    /// after is not waited for. Answered is not accepted: what was refused comes through `outcomes`. It sends
    /// nothing that would not be sent without it: where the device is not connected it waits, until the task
    /// is cancelled and it throws. Bytes of files are not waited for (`uploads`).
    public func waitForPendingWrites() async throws { fatalError() }
    public var status: AsyncStream<Status> { fatalError() }
    /// Bytes kept outside the rows: photos, videos, documents.
    public var attachments: Attachments { fatalError() }
    /// One partition of a table.
    public func partition<T: Table>(_ table: T.Type, _ value: String) -> Partition { fatalError() }
    /// Rows by their keys, brought in over the socket and held from then on.
    public func fetch<T: Table>(_ table: T.Type, keys: [String]) async throws { fatalError() }
  }

  /// The attachments of one sync actor. An attachment belongs to the actor it was made for.
  public final class Attachments: Sendable {
    /// Make an attachment from a file. The file is copied into this device's store and hashed,
    /// and sending goes on in the background, through relaunches of the app. What comes back is
    /// written into a row like any value. The row does not wait for the bytes, nor the bytes for
    /// the row.
    public func create(
      from file: URL,
      type: String,
      name: String? = nil,
      app: (any Encodable & Sendable)? = nil
    ) async throws -> Reference { fatalError() }
    /// Where the bytes are, from now on: once it is known, on each change, and again when the device
    /// is back online. No bytes are fetched.
    public func location(_ reference: Reference) -> AsyncStream<AttachmentLocation> { fatalError() }
    /// Bring the bytes to this device, and keep them while there is room.
    public func download(_ reference: Reference) async throws -> URL { fatalError() }
    /// The attachments on their way.
    public var uploads: AsyncStream<[Upload]> { fatalError() }
  }

  /// What asks for a page comes back with the range it is then in, and with nil where the partition was let go of.
  public final class Partition: Sendable {
    /// Take the newest page, and every new row from now on.
    @discardableResult public func want() async throws -> HeldRange? { fatalError() }
    /// Take the page before a range, and without one the page before the newest rows held now.
    @discardableResult public func older(_ range: HeldRange? = nil) async throws -> HeldRange? { fatalError() }
    /// Take the page after a range. Where it meets the next one the two are one.
    @discardableResult public func newer(_ range: HeldRange) async throws -> HeldRange? { fatalError() }
    /// Take a page on each side of an arrival, and the newest page as `want` does: where someone stopped reading, say.
    @discardableResult public func around(_ arrival: Int64) async throws -> HeldRange? { fatalError() }
    /// What is held, the oldest first. Between one range and the next there may be rows this device does not have.
    public var ranges: AsyncStream<[HeldRange]> { fatalError() }
    /// Stop receiving it, and remove its rows from this device. What was written to them is still sent.
    public func letGo() async throws { fatalError() }
  }
}

extension PrimaryKeyedTableDefinition {
  /// The order in which rows reached the sync actor, for a query of the app's: to select, to order by, or
  /// to compare. `actor` is the column that holds the name of the row's sync actor, as it was named to
  /// `holds`. Null where the actor has not confirmed the row yet. It is for reading, and for tables that
  /// are synced.
  public func arrival(in actor: some QueryExpression<String>) -> some QueryExpression<Int?> {
    SQLQueryExpression("", as: Int?.self)
  }
}

extension PrimaryKeyedTableDefinition {
  /// Whether the app has written the row and the sync actor has not answered yet, for a query of the app's:
  /// to select, or to filter by. True from the write until the result arrives, sent or not. A row the app
  /// deleted is not in its table to ask of: `Mofu.pending` counts those too.
  public func pending(in actor: some QueryExpression<String>) -> some QueryExpression<Bool> {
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
  public func pending(in actor: some QueryExpression<String>, key: any QueryExpression...) -> some QueryExpression<Bool> {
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
