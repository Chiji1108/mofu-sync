//! The proposed API of the SeaORM client, as declarations. Nothing here is
//! implemented: it is here so that the code on the site is checked by a
//! compiler, and so that what cannot be said in types shows.

use std::collections::BTreeSet;
use std::future::Future;
use std::marker::PhantomData;
use std::path::{Path, PathBuf};

use sea_orm::sea_query::SimpleExpr;
use sea_orm::{DatabaseConnection, DbErr, EntityTrait, PrimaryKeyTrait, Value};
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

/// Rows that were in a table before it was first synced.
pub enum Existing {
    /// They are sent to the sync actor, and merge with what it has.
    Keep,
    /// They are removed, and the sync actor's are taken.
    Replace,
}

/// One kind of sync actor a device holds, and where its rows are in the app's tables.
pub struct Holds;

impl Holds {
    pub fn of(_definition: &'static Definition) -> Self {
        todo!()
    }
    /// One of the app's entities for the definition, found by its table name. One not given is not held on this device.
    pub fn table<E: EntityTrait>(self, _entity: E) -> Self {
        todo!()
    }
    /// The column, in each of the tables, that holds the name of the sync actor a row belongs to.
    pub fn actor(self, _column: &str) -> Self {
        todo!()
    }
    /// Every row of the tables belongs to one sync actor.
    pub fn one_actor(self, _name: impl Into<String>) -> Self {
        todo!()
    }
    pub fn existing<E: EntityTrait>(self, _entity: E, _rows: Existing) -> Self {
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
    /// A generated definition, and the app's tables that hold it.
    pub fn holds(self, _holds: Holds) -> Self {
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
    Nowhere,
}

/// An attachment this device made, on its way to the server.
#[derive(Clone, Debug)]
pub struct Upload {
    /// The attachment id.
    pub id: String,
    pub size: u64,
    /// The bytes storage has taken.
    pub sent: u64,
    /// The server will not take it: "too large" or "taken". The write that references it comes back rejected.
    pub refused: Option<&'static str>,
}

/// What is said of a file beside its bytes.
#[derive(Default)]
pub struct About<'a> {
    pub name: Option<&'a str>,
    /// The app's own part, as JSON.
    pub app: Option<&'a str>,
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

/// The outcome of an operation of the app's, where it was not applied.
#[derive(Clone, Debug)]
pub struct OperationOutcome {
    /// Of this database alone, and never given again: of two that name one row, the greater is of the later write.
    pub id: i64,
    pub actor: String,
    pub table: String,
    pub key: Vec<Value>,
    pub change: Change,
    /// What it wrote, by column, and for a counter of an update what it added: to write again, or not. `None` for a delete.
    pub values: Option<Vec<(String, Value)>>,
    pub outcome: Outcome,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Change {
    Insert,
    Update,
    Delete,
}

#[derive(Clone, Debug)]
pub enum Outcome {
    /// The app's check on the server refused it, with its reason; or a column's resolution did.
    Rejected(String),
    /// The row was deleted, or made again, before the change arrived.
    Gone,
    /// No result will come (after a restore, say); whether it was applied is not known.
    Removed,
    /// Never sent, and it will not be: the sync actor was restored or let go of, or the app's sync contract changed what
    /// the operation means.
    Reset,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Status {
    /// Not connected. Changes are kept and sent later.
    Offline,
    /// Connected, with changes still to send or to receive.
    Syncing,
    /// Nothing to send, and everything received.
    Synced,
    /// The server does not take this app's sync contract: the app must be updated, or the server is mid-deploy.
    /// Changes are kept, and Mofu tries again.
    Incompatible,
    /// Nobody is signed in at the server, or another than the database's account. Like the two that follow it is what the server has
    /// said: nothing is tried again until the app calls `connect`, and the rows, the changes and the files are kept.
    Unauthenticated,
    /// The person may not connect to this sync actor.
    Refused,
    /// The sync actor is no more.
    Ended,
    /// This database's client id is not the one this installation is known by, or the server has
    /// applied changes it never sent: it may have come from a backup or from another machine. Nothing is sent or received until the app
    /// calls `start_as_new_client`.
    ClientUnconfirmed,
}

/// What `outcomes` gives.
pub struct Outcomes<'a>(std::marker::PhantomData<&'a ()>);

impl Outcomes<'_> {
    /// Waits for the next. The one before is kept in the database until then: where the app is closed before, it is told again.
    pub async fn next(&mut self) -> Result<OperationOutcome, Error> {
        todo!()
    }
}

pub struct Mofu;

impl Mofu {
    /// The database is the app's own, already open and migrated. `account` is whose it is: the person signed in, named as the
    /// app's Worker names them to the sync actor. The first one it is opened for has it from then on, and `start` for another
    /// fails before anything is read. Until someone is signed in the app uses its database without Mofu.
    pub fn builder(_db: DatabaseConnection, _account: impl Into<String>) -> Builder {
        todo!()
    }
    /// A sync actor, by its name. This alone connects to nothing and stores nothing.
    pub fn actor(&self, _name: &str) -> Actor<'_> {
        todo!()
    }
    /// The outcomes of operations that were not applied. The rows are already as the server has them.
    pub fn outcomes(&self) -> Outcomes<'_> {
        todo!()
    }
    /// The sync actors this device has something for that they may not have, by name, those not connected too:
    /// a change of the app's they have not answered, of a row deleted or let go of as well, or a file not known
    /// to be stored (`uploads`). It is what `let_go` fails on. Empty, nothing is lost by signing out.
    pub fn pending(&self) -> watch::Receiver<BTreeSet<String>> {
        todo!()
    }
    /// Go on as a new client, where the status is `ClientUnconfirmed`. The database takes a new
    /// client id, and every sync actor it holds is reset: what was not confirmed leaves the outbox
    /// and comes through `outcomes` as removed, since the database it came from may have sent it.
    /// Rows are kept, and each actor is then taken whole.
    pub async fn start_as_new_client(&self) -> Result<(), Error> {
        todo!()
    }
    /// A migration that drops a column, or rebuilds or drops a synced table. What it writes is not sent.
    pub async fn migrate<F, Fut>(&self, _migration: F) -> Result<(), Error>
    where
        F: FnOnce() -> Fut,
        Fut: Future<Output = Result<(), DbErr>>,
    {
        todo!()
    }
}

/// One sync actor, as this device has it.
pub struct Actor<'a>(PhantomData<&'a Mofu>);

impl Actor<'_> {
    /// Hold it, and stay connected to it: its rows arrive in the app's tables, and what the app writes
    /// there is sent. Connects again by itself after a connection is lost. It does not wait to be
    /// connected: `status` says.
    pub async fn connect(&self) -> Result<(), Error> {
        todo!()
    }
    /// Disconnect, and stay so. Its rows stay, and what the app writes to them is recorded, and sent
    /// once connected again.
    pub async fn disconnect(&self) -> Result<(), Error> {
        todo!()
    }
    /// Stop holding it. Its rows and files are removed from this device; nothing is deleted on the server.
    /// Where that would lose something, it gives `Error::PendingChanges` and changes nothing.
    pub async fn let_go(&self) -> Result<(), Error> {
        todo!()
    }
    /// Stop holding it, whatever only this device has. The changes come through `outcomes`, `Reset` where
    /// they were never sent and `Removed` where they were and may have been applied, and the files are gone.
    pub async fn let_go_discarding(&self) -> Result<(), Error> {
        todo!()
    }
    /// Wait until the actor has answered everything written on this device up to the call. What is written
    /// after is not waited for. Answered is not accepted: what was refused comes through `outcomes`. It sends
    /// nothing that would not be sent without it: where the device is not connected it waits, and dropping the
    /// future ends the wait. Bytes of files are not waited for (`uploads`).
    pub async fn wait_for_pending_writes(&self) -> Result<(), Error> {
        todo!()
    }
    pub fn status(&self) -> watch::Receiver<Status> {
        todo!()
    }
    /// Bytes kept outside the rows: photos, videos, documents.
    pub fn attachments(&self) -> Attachments<'_> {
        todo!()
    }
    /// One partition of a table.
    pub fn partition<E: EntityTrait>(&self, _entity: E, _value: impl Into<Value>) -> Partition<'_, E> {
        todo!()
    }
    /// Rows by their keys, brought in over the socket and held from then on.
    pub async fn fetch<E: EntityTrait>(&self, _entity: E, _keys: impl IntoIterator<Item = Key<E>>) -> Result<(), Error> {
        todo!()
    }
}

/// The order in which rows reached the sync actor, for a query of the app's: to select, to order by, or to
/// compare. `actor` is the column that holds the name of the row's sync actor, as it was named to `Holds`. NULL
/// where the actor has not confirmed the row yet. It is for reading, and for tables that are synced.
pub fn arrival<E: EntityTrait>(_entity: E, _actor: E::Column) -> SimpleExpr {
    todo!()
}

/// Whether the app has written the row and the sync actor has not answered yet, for a query of the app's: to
/// select, or to filter by. `actor` is as it is for `arrival`. True from the write until the result arrives,
/// sent or not. A row the app deleted is not in its table to ask of: `Mofu::pending` counts those too.
pub fn pending<E: EntityTrait>(_entity: E, _actor: E::Column) -> SimpleExpr {
    todo!()
}

pub struct Partition<'a, E>(PhantomData<(&'a Mofu, E)>);

/// Rows of a partition that this device holds with none missing between them: those whose arrival is greater than `after`,
/// and no greater than `through`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct HeldRange {
    /// 0 where the first row of all is held: there is nothing older to ask for.
    pub after: i64,
    /// `None` where the newest row is held: new rows join this range as they come.
    pub through: Option<i64>,
}

/// What asks for a page comes back with the range it is then in, and with `None` where the partition was let go of.
impl<E: EntityTrait> Partition<'_, E> {
    /// Take the newest page, and every new row from now on.
    pub async fn want(&self) -> Result<Option<HeldRange>, Error> {
        todo!()
    }
    /// Take the page before a range, and with `None` the page before the newest rows held now.
    pub async fn older(&self, _range: Option<HeldRange>) -> Result<Option<HeldRange>, Error> {
        todo!()
    }
    /// Take the page after a range. Where it meets the next one the two are one.
    pub async fn newer(&self, _range: HeldRange) -> Result<Option<HeldRange>, Error> {
        todo!()
    }
    /// Take a page on each side of an arrival, and the newest page as `want` does: where someone stopped reading, say.
    pub async fn around(&self, _arrival: i64) -> Result<Option<HeldRange>, Error> {
        todo!()
    }
    /// What is held, the oldest first. Between one range and the next there may be rows this device does not have.
    pub fn ranges(&self) -> watch::Receiver<Vec<HeldRange>> {
        todo!()
    }
    /// Stop receiving it, and remove its rows from this device. What was written to them is still sent.
    pub async fn let_go(&self) -> Result<(), Error> {
        todo!()
    }
}
