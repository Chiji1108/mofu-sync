//! Mofu's Rust SDK. Local operations are synchronous SQLite transactions.
//! Use [Database::run] to move work off an async executor.
#![forbid(unsafe_code)]

mod pb {
    include!(concat!(env!("OUT_DIR"), "/mofu.v1.rs"));
}

mod delivery;
pub use delivery::{Key, RecordStatus};
mod credential;
pub use credential::SyncToken;
mod logical;
pub use logical::{DateOnly, Id, Instant, TimeOnly, new_id};
mod observe;
pub use observe::Subscription;
mod relations;
pub use relations::{Family, FamilyQuery, Joined, JoinedQuery, Many, Reference, Related};
mod page;
pub use page::{Coverage, Page};
mod profile;
pub use profile::{PlanStep, QueryProfile, QueryTrace};
mod projection;
pub use projection::{Aggregate, Projection, Select, count_rows};
mod query;
mod replica;
pub use replica::ReplicaOptions;
mod scope;
mod statement;
pub use statement::{SqlQuery, sql_list};
mod store;
pub use scope::{Scope, Scoped};
mod sync;
mod validation;
pub use validation::{FieldRule, ValidationError, ValidationIssue};
mod values;
mod wire;
pub use sync::{
    Actor, ActorDelivery, Client, DeliverySummary, DownloadOptions, Partition, Status, SyncAttempt,
    Upload, UploadRejection,
};

mod write;
pub use query::{Assignment, Column, Filter, Order, Query, Table};
pub use rusqlite::{params, params_from_iter, types::Value as SqlValue};
pub use store::{Database, FailedChange, Failure, HeldRange, Pending};
pub use values::{Attachment, Element, Record, Scalar, SqlRow, ValueCodec};
pub use write::Input;

#[derive(Debug, Clone, Copy)]
pub struct Schema(&'static str);
impl Schema {
    /// Open a local file. Supply an identity through Database::open for a signed-in account.
    pub fn open(self, path: impl AsRef<std::path::Path>) -> Result<Database> {
        Database::open(path, self, "")
    }
    pub fn in_memory(self) -> Result<Database> {
        Database::in_memory(self, "")
    }
    pub const fn new(json: &'static str) -> Self {
        Self(json)
    }
}
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct ActorKind(&'static str);
impl ActorKind {
    pub const fn new(name: &'static str) -> Self {
        Self(name)
    }
    pub fn name(self) -> &'static str {
        self.0
    }
}

#[derive(thiserror::Error, Debug)]
pub enum Error {
    #[error("Shared refresh stopped. {0}")]
    Hold(#[source] std::sync::Arc<Error>),
    #[error(transparent)]
    Sqlite(#[from] rusqlite::Error),
    #[error(transparent)]
    Validation(#[from] ValidationError),
    #[error(transparent)]
    Json(#[from] serde_json::Error),
    #[error(transparent)]
    Http(reqwest::Error),
    #[error("Sync returned HTTP {status}.")]
    HttpStatus {
        status: u16,
        request_id: Option<String>,
        retry_after: Option<String>,
    },
    #[error(transparent)]
    Url(#[from] url::ParseError),
    #[error(transparent)]
    Decode(#[from] prost::DecodeError),
    #[error(transparent)]
    Hex(#[from] hex::FromHexError),
    #[error(transparent)]
    Task(#[from] tokio::task::JoinError),
    #[error(transparent)]
    Io(#[from] std::io::Error),
    #[error("Unexpected sync response. {0}")]
    Protocol(String),
    #[error("Invalid schema. {0}")]
    Schema(String),
    #[error("Invalid value. {0}")]
    Value(String),
    #[error("This database belongs to another identity. Use a file per account.")]
    DifferentAccount,
    #[error(
        "The replica marker is missing or different. Keep a backup and open with recover_copy enabled to quarantine pending writes."
    )]
    ReplicaChanged,
    #[error("The attachment is still being uploaded.")]
    AttachmentPending,
    #[error("The attachment is unavailable.")]
    AttachmentUnavailable,
    #[error("This attachment exceeds the download limit.")]
    AttachmentExceedsLimit,
    #[error("This database is read-only.")]
    ReadOnly,
    #[error("Sync requires a valid account and token.")]
    NotSignedIn,
    #[error("This account does not have access.")]
    AccessDenied,
    #[error("This actor has been deleted.")]
    Ended,
    #[error("This schema is incompatible with the server.")]
    Incompatible,
    #[error("SQLite rejected a received change. Check local constraints and existing keys, then retry sync.")]
    LocalConflict,
    #[error("This device needs a new snapshot.")]
    OutOfStep,
    #[error("There are {writes} unconfirmed writes and {uploads} uploads on this device.")]
    Pending { writes: u64, uploads: u64 },
}
pub type Result<T> = std::result::Result<T, Error>;

impl From<reqwest::Error> for Error {
    fn from(error: reqwest::Error) -> Self {
        // URLs can contain the account and actor identifiers.
        Self::Http(error.without_url())
    }
}
