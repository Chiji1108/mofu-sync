//! The proposed API of the SeaORM client, as declarations. Nothing here is
//! implemented: it is here so that the code on the site is checked by a
//! compiler, and so that what cannot be said in types shows.

use std::collections::BTreeSet;
use std::future::Future;
use std::marker::PhantomData;
use std::path::{Path, PathBuf};

use sea_orm::sea_query::SimpleExpr;
use sea_orm::{ColumnTrait, DatabaseConnection, DbErr, EntityTrait, PrimaryKeyTrait, Value};
use tokio::sync::watch;

type Key<E> = <<E as EntityTrait>::PrimaryKey as PrimaryKeyTrait>::ValueType;

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum ColumnType {
    Integer,
    Real,
    Text,
    Blob,
}

/// What is sent of a write to a column. How the sync actor resolves it is the server's alone.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Representation {
    /// The value written, and the version it was written on. Every write is sent.
    Value,
    /// How much was added.
    Counter,
    /// The elements added and removed.
    Set,
    /// The keys set and removed.
    Map,
    /// A merge payload of this format.
    Payload { format: &'static str },
}

/// One column of a synced table.
#[derive(Debug)]
pub struct ColumnDefinition {
    pub name: &'static str,
    pub kind: ColumnType,
    pub nullable: bool,
    pub representation: Representation,
    /// The column holds a reference to bytes kept outside the row.
    pub attachment: bool,
}

/// The row each row of a table follows, and the columns that hold its key.
#[derive(Debug)]
pub struct Follows {
    pub table: &'static str,
    pub by: &'static [&'static str],
}

/// One synced table.
#[derive(Debug)]
pub struct TableDefinition {
    pub name: &'static str,
    pub key: &'static [&'static str],
    pub columns: &'static [ColumnDefinition],
    pub partition_by: Option<&'static str>,
    pub paged: bool,
    pub follows: Option<Follows>,
}

/// A sync definition: what `mofu generate` writes. The app does not write one.
#[derive(Debug)]
pub struct Definition {
    /// The form of this value. A client refuses one it was not built for.
    pub format: u32,
    /// The name of this kind of sync actor.
    pub actor: &'static str,
    /// What the device says in hello, and the actor compares.
    pub digest: &'static str,
    pub tables: &'static [TableDefinition],
}

/// A definition, and the app's entities that hold its rows. Each has one column more, named as the definition's actor is.
pub struct SyncedTables;

impl SyncedTables {
    pub fn of(_definition: &'static Definition) -> Self {
        todo!()
    }
    pub fn table<E: EntityTrait>(self, _entity: E) -> Self {
        todo!()
    }
}

pub struct Builder;

impl Builder {
    /// Where the app's Worker is. A sync actor's name is added to it.
    pub fn server(self, _url: impl Into<String>) -> Self {
        todo!()
    }
    /// Asked for before each connection: what the app's Worker knows the person by.
    pub fn token<F, Fut>(self, _token: F) -> Self
    where
        F: Fn() -> Fut + Send + Sync + 'static,
        Fut: Future<Output = Option<String>> + Send,
    {
        todo!()
    }
    /// Who is signed in, as the server names them.
    pub fn identity(self, _identity: impl Into<String>) -> Self {
        todo!()
    }
    pub fn tables(self, _tables: SyncedTables) -> Self {
        todo!()
    }
    /// The app's own migrations, run where Mofu's triggers are off.
    pub fn migrate<F, Fut>(self, _migrate: F) -> Self
    where
        F: FnOnce(DatabaseConnection) -> Fut + Send + 'static,
        Fut: Future<Output = Result<(), DbErr>> + Send,
    {
        todo!()
    }
    /// Where this device keeps the bytes of attachments, and the most room they may take. One not
    /// yet stored on the server, or that a write still to send references, is never removed.
    pub fn attachments(self, _directory: impl Into<PathBuf>, _max_bytes: Option<u64>) -> Self {
        todo!()
    }
    /// Reads the app's tables as SQLite reports them and compares them with
    /// the definitions, failing with what differs. Then makes Mofu's tables
    /// and triggers match, and begins sending.
    pub async fn start(self) -> Result<Mofu, Error> {
        todo!()
    }
}

#[derive(Debug)]
pub enum Error {
    Db(DbErr),
    /// A table is not what its definition says: another key, a column of another type, no column for the actor.
    Table(String),
    /// A file could not be read or written, or what was read is not what its reference says.
    File(String),
    /// Letting go of a sync actor would lose what only this device has. Nothing was changed.
    PendingChanges {
        /// A change the actor has not answered, sent or not. `wait_for_pending_writes` waits for it.
        writes: bool,
        /// A file the server is not known to have: on its way, or refused, for which no wait helps.
        /// `uploads` says which.
        uploads: bool,
    },
    /// What was waited for will not come: Mofu has stopped trying to reach the sync actor. What was brought in before it stays.
    Unavailable(Stopped),
}

/// Why Mofu has stopped trying by itself. The rows, the changes and the files are kept, and nothing is tried again until the app
/// calls `retry`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Stopped {
    /// Nobody is signed in at the server, or another than the database's.
    Unauthenticated,
    /// The person may not connect to this sync actor.
    NoAccess,
    /// The sync actor is no more.
    Deleted,
    /// The app took it off this device.
    Removed,
}

/// What an attachment column holds: bytes kept outside the row, named. Mofu makes one from a
/// file, and the app writes `json()` into a text column like any value.
#[derive(Clone, Debug, PartialEq)]
pub struct Reference {
    /// The attachment id: 32 hex digits, made on the device.
    pub id: String,
    /// The number of bytes.
    pub size: u64,
    /// The media type, as the device said it.
    pub media_type: String,
    pub name: Option<String>,
    /// The app's own part, as JSON: a width, a duration.
    pub app: Option<String>,
}

impl Reference {
    pub fn parse(_json: &str) -> Result<Self, Error> {
        todo!()
    }
    /// What the column holds.
    pub fn json(&self) -> String {
        todo!()
    }
}

/// Where the bytes of a reference are, for this device.
#[derive(Clone, Debug)]
pub enum AttachmentLocation {
    /// Here, and whole.
    Device(PathBuf),
    /// On the server, at a URL that does not change. The headers say who is asking.
    Server { url: String, headers: Vec<(String, String)> },
    /// The device that made it has not sent its bytes yet.
    Pending,
    /// Released, or not this person's to read.
    Unavailable,
}

/// An attachment this device made, on its way to the server.
#[derive(Clone, Debug)]
pub struct Upload {
    /// The attachment id.
    pub id: String,
    pub size: u64,
    /// The bytes storage has taken.
    pub sent: u64,
    /// The server will not take it. The write that references it comes back rejected.
    pub rejected: Option<UploadRejected>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum UploadRejected {
    TooLarge,
    IdTaken,
}

/// What is said of a file beside its bytes.
#[derive(Default)]
pub struct About<'a> {
    pub name: Option<&'a str>,
    /// The app's own part, as JSON.
    pub meta: Option<&'a str>,
}

/// The attachments of one sync actor. An attachment belongs to the actor it was made for.
pub struct Attachments<'a>(PhantomData<&'a Mofu>);

impl Attachments<'_> {
    /// Make an attachment from a file. The file is copied into this device's store and hashed,
    /// and sending begins when there is a connection. What comes back is written into a row
    /// like any value. The row does not wait for the bytes, nor the bytes for the row.
    pub async fn create(&self, _file: &Path, _media_type: &str, _about: About<'_>) -> Result<Reference, Error> {
        todo!()
    }
    /// Where the bytes are, from now on: `None` until it is known, then each change, and again when
    /// the device is back online. No bytes are fetched.
    pub fn location(&self, _reference: &Reference) -> watch::Receiver<Option<AttachmentLocation>> {
        todo!()
    }
    /// Bring the bytes to this device, and keep them while there is room.
    pub async fn download(&self, _reference: &Reference) -> Result<PathBuf, Error> {
        todo!()
    }
    /// The attachments on their way.
    pub fn uploads(&self) -> watch::Receiver<Vec<Upload>> {
        todo!()
    }
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{self:?}")
    }
}
impl std::error::Error for Error {}

/// A change the server did not apply. The row is already as the server has it.
#[derive(Clone, Debug)]
pub struct FailedChange {
    pub id: i64,
    pub actor: ActorName,
    pub table: String,
    pub change: Change,
    pub failure: Failure,
}

impl FailedChange {
    /// What was written to a column, where the change is one of this table's and wrote it.
    pub fn value<C: ColumnTrait>(&self, _column: C) -> Option<Value> {
        todo!()
    }
}

#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct ActorName {
    pub kind: &'static str,
    pub id: String,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Change {
    Insert,
    Update,
    Delete,
}

#[derive(Clone, Debug)]
pub enum Failure {
    Rejected(String),
    RowDeleted,
    /// It may have been applied.
    Unknown,
    /// It was not applied, and will not be.
    NotSent,
}

/// Whether what is asked of is here. `Ready`: it is, and nothing there is nothing to show. `Loading`: it is coming.
/// `Unavailable`: it is not here and cannot come now; the actor's `connection` says why.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Status {
    Loading,
    Ready,
    Unavailable,
}

/// How this device stands with a sync actor.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Connection {
    /// Not tried yet, or being tried.
    Connecting,
    /// Not connected. Changes are kept and sent later, and Mofu tries again.
    Offline,
    /// Connected, with changes still to send or to receive.
    Syncing,
    /// Nothing to send, and everything received.
    Synced,
    /// The server does not take this app's sync contract: the app must be updated, or the server is mid-deploy.
    /// Changes are kept, and Mofu tries again.
    Incompatible,
    /// Mofu has stopped trying.
    Stopped(Stopped),
}

/// What `failed_changes` gives.
pub struct FailedChanges<'a>(std::marker::PhantomData<&'a ()>);

impl FailedChanges<'_> {
    /// Waits for the next. The one before is kept in the database until then: where the app is closed before, it is told again.
    pub async fn next(&mut self) -> Result<FailedChange, Error> {
        todo!()
    }
}

pub struct Mofu;

impl Mofu {
    pub fn builder(_db: DatabaseConnection) -> Builder {
        todo!()
    }
    /// A sync actor. This alone connects to nothing and stores nothing.
    pub fn actor(&self, _definition: &'static Definition, _id: &str) -> Actor<'_> {
        todo!()
    }
    pub fn failed_changes(&self) -> FailedChanges<'_> {
        todo!()
    }
    pub fn pending(&self) -> watch::Receiver<BTreeSet<ActorName>> {
        todo!()
    }
}

/// Kept for as long as this is: let it drop to release.
#[must_use = "dropped at once, it holds nothing"]
pub struct Hold<'a>(PhantomData<&'a Mofu>);
impl Drop for Hold<'_> {
    fn drop(&mut self) {}
}

pub struct Actor<'a>(PhantomData<&'a Mofu>);

impl<'a> Actor<'a> {
    pub fn id(&self) -> &str {
        todo!()
    }
    /// Stay connected, for as long as what is given back is kept.
    pub fn hold(&self) -> Hold<'a> {
        todo!()
    }
    /// Try again now: where Mofu has stopped, or rather than wait for its next try.
    pub fn retry(&self) {
        todo!()
    }
    /// Of the tables that are held whole.
    pub fn status(&self) -> watch::Receiver<Status> {
        todo!()
    }
    pub fn connection(&self) -> watch::Receiver<Connection> {
        todo!()
    }
    pub fn partition<E: EntityTrait>(&self, _entity: E, _value: impl Into<Value>) -> Partition<'a, E> {
        todo!()
    }
    /// It waits, and fails, as the loads of a `Partition` do.
    pub async fn load_rows<E: EntityTrait>(&self, _entity: E, _keys: impl IntoIterator<Item = Key<E>>) -> Result<(), Error> {
        todo!()
    }
    /// Until the actor has answered everything written up to the call. It waits, and fails, as the loads of a `Partition` do.
    pub async fn wait_for_pending_writes(&self) -> Result<(), Error> {
        todo!()
    }
    /// Fails with `Error::PendingChanges`, and changes nothing, where something is only on this device.
    pub async fn remove_from_device(&self) -> Result<(), Error> {
        todo!()
    }
    pub async fn remove_from_device_discarding_changes(&self) -> Result<(), Error> {
        todo!()
    }
    pub fn attachments(&self) -> Attachments<'_> {
        todo!()
    }
}

/// The order in which rows reached the sync actor, for a query of the app's: to select, to order by, or to
/// compare. `actor` is the column that holds the name of the row's sync actor. NULL
/// where the actor has not confirmed the row yet. It is for reading, and for tables that are synced.
pub fn arrival<E: EntityTrait>(_entity: E, _actor: E::Column) -> SimpleExpr {
    todo!()
}

/// Whether the app has written the row and the sync actor has not answered yet, for a query of the app's: to
/// select, or to filter by. `actor` is as it is for `arrival`. True from the write until the result arrives,
/// sent or not. A row the app deleted is not in its table to ask of: `Mofu::pending` counts those too.
pub fn is_pending<E: EntityTrait>(_entity: E, _actor: E::Column) -> SimpleExpr {
    todo!()
}

/// One partition of a table, in one sync actor. Naming it does nothing.
///
/// Each `load_…` ends once the rows are in the app's table, and holds the partition until then. Where what it asks for is here
/// already, it ends at once, connected or not. While Mofu itself goes on trying (`Connecting`, `Offline`, `Incompatible`) it waits;
/// dropped, it ends. Where Mofu has stopped trying it fails with `Error::Unavailable`.
pub struct Partition<'a, E>(PhantomData<(&'a Mofu, E)>);

/// Rows of a partition that this device holds with none missing between them: those whose arrival is greater than `after`,
/// and no greater than `through`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct HeldRange {
    pub after: i64,
    /// `None` where the newest row is held: new rows join this range as they come.
    pub through: Option<i64>,
}

impl HeldRange {
    pub fn has_older(&self) -> bool {
        self.after > 0
    }
    pub fn has_newer(&self) -> bool {
        self.through.is_some()
    }
}

impl<'a, E: EntityTrait> Partition<'a, E> {
    pub fn status(&self) -> watch::Receiver<Status> {
        todo!()
    }
    /// Keep it on this device and up to date, and its actor connected, for as long as what is given back is kept.
    pub fn hold(&self) -> Hold<'a> {
        todo!()
    }
    pub async fn load_newest(&self) -> Result<(), Error> {
        todo!()
    }
    /// The page before a range, or before the newest rows held where none is named.
    pub async fn load_older(&self, _range: Option<HeldRange>) -> Result<(), Error> {
        todo!()
    }
    pub async fn load_newer(&self, _range: HeldRange) -> Result<(), Error> {
        todo!()
    }
    /// A page on each side of an arrival, and the newest page.
    pub async fn load_around(&self, _arrival: i64) -> Result<(), Error> {
        todo!()
    }
    pub fn ranges(&self) -> watch::Receiver<Vec<HeldRange>> {
        todo!()
    }
}
