//! The proposed API of the SeaORM client, as declarations. Nothing here is
//! implemented: it is here so that the code on the site is checked by a
//! compiler, and so that what cannot be said in types shows.

use std::future::Future;
use std::marker::PhantomData;

use sea_orm::{DatabaseConnection, DbErr, EntityTrait, PrimaryKeyTrait, Value};
use tokio::sync::{broadcast, watch};

type Key<E> = <<E as EntityTrait>::PrimaryKey as PrimaryKeyTrait>::ValueType;

/// What Mofu is told of one synced table. The columns are the entity's own.
pub struct Table<E: EntityTrait>(PhantomData<E>);

/// Rows that were in a table before it was first synced.
pub enum Existing {
    /// They are sent to the sync actor, and merge with what it has.
    Keep,
    /// They are removed, and the sync actor's are taken.
    Replace,
}

impl<E: EntityTrait> Table<E> {
    pub fn of(_entity: E) -> Self {
        todo!()
    }
    /// The column that holds the name of the sync actor a row belongs to.
    pub fn actor(self, _column: E::Column) -> Self {
        todo!()
    }
    /// The whole table belongs to one sync actor.
    pub fn one_actor(self, _name: impl Into<String>) -> Self {
        todo!()
    }
    /// A column held as a counter: what is sent is how much was added.
    pub fn counter(self, _column: E::Column) -> Self {
        todo!()
    }
    /// The column that says which partition a row is in. It never changes.
    pub fn partition(self, _column: E::Column) -> Self {
        todo!()
    }
    /// Held by the page: the newest rows, and older ones as the app asks.
    pub fn paged(self) -> Self {
        todo!()
    }
    /// The row each row of this table goes with, and the columns that hold its key.
    pub fn goes_with<P: EntityTrait>(self, _parent: P, _by: impl IntoIterator<Item = E::Column>) -> Self {
        todo!()
    }
    pub fn existing(self, _rows: Existing) -> Self {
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
    /// The number of the app's schema for its synced tables.
    pub fn schema(self, _number: u32) -> Self {
        todo!()
    }
    pub fn table<E: EntityTrait>(self, _table: Table<E>) -> Self {
        todo!()
    }
    /// Makes Mofu's tables and triggers match the app's tables, and begins sending.
    pub async fn start(self) -> Result<Mofu, Error> {
        todo!()
    }
}

#[derive(Debug)]
pub enum Error {
    Db(DbErr),
    /// A table is not what was said of it: a counter that may be null, a partition that is not a column.
    Table(String),
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{self:?}")
    }
}
impl std::error::Error for Error {}

/// A change of the app's that did not hold, and why.
#[derive(Clone, Debug)]
pub struct Told {
    pub actor: String,
    pub table: String,
    pub key: Vec<Value>,
    pub why: Why,
}

#[derive(Clone, Debug)]
pub enum Why {
    /// The app's check on the server refused it, with its reason; or a column's rule did.
    Rejected(String),
    /// The row was deleted, or made again, before the change arrived.
    Gone,
    /// The database was put back from a copy; whether the change was applied is not known.
    Removed,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Status {
    /// Not connected. Changes are kept and sent later.
    Offline,
    /// Connected, with changes still to send or to receive.
    Syncing,
    /// Nothing to send, and everything received.
    Synced,
    /// The server no longer takes this app's schema: the app must be updated.
    UpdateNeeded,
    /// The person may not connect to this sync actor, or it has ended.
    Refused,
}

pub struct Mofu;

impl Mofu {
    /// The database is the app's own, already open and migrated.
    pub fn builder(_db: DatabaseConnection) -> Builder {
        todo!()
    }
    /// Begin holding a sync actor. Its rows arrive in the app's tables.
    pub async fn open(&self, _actor: &str) -> Result<Actor<'_>, Error> {
        todo!()
    }
    /// Stop holding it. Its rows are removed from this device; nothing is deleted on the server.
    pub async fn close(&self, _actor: &str) -> Result<(), Error> {
        todo!()
    }
    /// Changes that did not hold. The rows are already as the server has them.
    pub fn told(&self) -> broadcast::Receiver<Told> {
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

/// One sync actor this device holds.
pub struct Actor<'a>(PhantomData<&'a Mofu>);

impl Actor<'_> {
    pub fn status(&self) -> watch::Receiver<Status> {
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
    /// Where a row stands in the order rows reached the server. None until the server has confirmed it.
    pub async fn arrival<E: EntityTrait>(&self, _entity: E, _key: Key<E>) -> Result<Option<u64>, Error> {
        todo!()
    }
}

pub struct Partition<'a, E>(PhantomData<(&'a Mofu, E)>);

/// How much of a partition this device holds.
pub struct Held {
    /// Every row from the first is held: there is nothing older to ask for.
    pub from_the_first: bool,
}

impl<E: EntityTrait> Partition<'_, E> {
    /// Take the newest page, and every new row from now on.
    pub async fn want(&self) -> Result<Held, Error> {
        todo!()
    }
    /// Take the page before what is held.
    pub async fn older(&self) -> Result<Held, Error> {
        todo!()
    }
    /// Stop receiving it, and remove its rows from this device.
    pub async fn let_go(&self) -> Result<(), Error> {
        todo!()
    }
}
