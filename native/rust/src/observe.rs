use crate::{Database, Error, QueryProfile, QueryTrace, Result};
use futures_util::{Stream, StreamExt, stream};
use parking_lot::Mutex;
use rusqlite::{
    Connection,
    hooks::{AuthAction, AuthContext, Authorization},
};
use std::{
    collections::{HashMap, HashSet},
    pin::Pin,
    sync::Arc,
    task::{Context, Poll},
    time::Duration,
};

#[derive(Default, Clone)]
pub(crate) struct Tracker(Arc<Mutex<Policy>>);

#[derive(Default)]
enum Policy {
    #[default]
    Internal,
    Application {
        in_transaction: bool,
    },
    Reading(ReadContext),
}

#[derive(Default)]
struct ReadContext {
    tables: HashSet<String>,
    trace: Option<Vec<QueryTrace>>,
}

pub(crate) struct Reset(Tracker);
impl Drop for Reset {
    fn drop(&mut self) {
        *self.0.0.lock() = Policy::Internal;
    }
}

impl Tracker {
    pub(crate) fn install(connection: &mut Connection) -> Result<Self> {
        let tracker = Self::default();
        let active = tracker.clone();
        connection.authorizer(Some(move |ctx: AuthContext<'_>| {
            let mut policy = active.0.lock();
            let tables = match &mut *policy {
                Policy::Internal => return Authorization::Allow,
                Policy::Application { .. } => {
                    return match ctx.action {
                        // SQLite classifies COMMIT and ATTACH as read-only.
                        AuthAction::Transaction { .. }
                        | AuthAction::Savepoint { .. }
                        | AuthAction::Attach { .. }
                        | AuthAction::Detach { .. } => Authorization::Deny,
                        AuthAction::Pragma {
                            pragma_name,
                            pragma_value: Some(_),
                        } if !matches!(
                            pragma_name.to_ascii_lowercase().as_str(),
                            "table_info"
                                | "table_xinfo"
                                | "index_info"
                                | "index_xinfo"
                                | "index_list"
                                | "foreign_key_list"
                        ) =>
                        {
                            Authorization::Deny
                        }
                        _ => Authorization::Allow,
                    };
                }
                Policy::Reading(read) => &mut read.tables,
            };
            match ctx.action {
                AuthAction::Read { table_name, .. } => {
                    tables.insert(table_name.to_owned());
                    Authorization::Allow
                }
                // FTS5 reads data_version on first use after reopening the file.
                AuthAction::Pragma {
                    pragma_name: "data_version",
                    pragma_value: None,
                } => Authorization::Allow,
                AuthAction::Select | AuthAction::Function { .. } | AuthAction::Recursive => {
                    Authorization::Allow
                }
                _ => Authorization::Deny,
            }
        }))?;
        Ok(tracker)
    }
    pub(crate) fn active(&self) -> bool {
        matches!(*self.0.lock(), Policy::Reading(..))
    }

    // Hold a single guard around an application transaction. Subsequent
    // calls must not continue in autocommit after e.g. INSERT OR ROLLBACK.
    pub(crate) fn application(&self, db: &Connection) -> Result<Option<Reset>> {
        let mut policy = self.0.lock();
        match *policy {
            Policy::Internal => {
                *policy = Policy::Application {
                    in_transaction: !db.is_autocommit(),
                };
                Ok(Some(Reset(self.clone())))
            }
            Policy::Application {
                in_transaction: true,
            } if db.is_autocommit() => {
                Err(Error::Value("SQLite rolled back the transaction".into()))
            }
            _ => Ok(None),
        }
    }

    pub(crate) fn depend_on(&self, tables: &[&str]) {
        if let Policy::Reading(read) = &mut *self.0.lock() {
            read.tables
                .extend(tables.iter().map(|name| (*name).to_owned()));
        }
    }

    pub(crate) fn profiling(&self) -> bool {
        matches!(
            *self.0.lock(),
            Policy::Reading(ReadContext { trace: Some(_), .. })
        )
    }

    pub(crate) fn record(&self, trace: QueryTrace) {
        if let Policy::Reading(ReadContext {
            trace: Some(log), ..
        }) = &mut *self.0.lock()
        {
            log.push(trace);
        }
    }

    pub(crate) fn profile<T>(&self, body: impl FnOnce() -> Result<T>) -> Result<QueryProfile<T>> {
        let (value, read) = self.read(body, true)?;
        Ok(QueryProfile {
            value,
            statements: read.trace.unwrap_or_default(),
        })
    }

    pub(crate) fn track<T>(
        &self,
        body: impl FnOnce() -> Result<T>,
    ) -> Result<(T, HashSet<String>)> {
        let (value, read) = self.read(body, false)?;
        Ok((value, read.tables))
    }

    fn read<T>(&self, body: impl FnOnce() -> Result<T>, profile: bool) -> Result<(T, ReadContext)> {
        if !matches!(*self.0.lock(), Policy::Internal) {
            return Err(Error::Value("nested read transaction".into()));
        }
        *self.0.lock() = Policy::Reading(ReadContext {
            trace: profile.then(Vec::new),
            ..Default::default()
        });
        let _clear = Reset(self.clone());
        let value = body()?;
        let Policy::Reading(read) = std::mem::take(&mut *self.0.lock()) else {
            unreachable!("the read guard owns the connection")
        };
        Ok((value, read))
    }
}

#[derive(Default)]
pub(crate) struct Dependencies {
    pub(crate) data_version: Option<i64>,
    pub(crate) schema: Option<i64>,
    pub(crate) tables: Option<HashMap<String, i64>>,
}

/// An asynchronous stream of distinct snapshots. Reads run on a blocking
/// thread. No background task or registered listener survives a dropped stream.
pub struct Subscription<T>(stream::BoxStream<'static, Result<T>>);
impl<T> Stream for Subscription<T> {
    type Item = Result<T>;
    fn poll_next(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Self::Item>> {
        self.0.as_mut().poll_next(cx)
    }
}
impl<T> Subscription<T> {
    /// Convenience for a consumer interested in the next snapshot. Use
    /// StreamExt::next(&mut snapshots) for the optional stream item.
    pub async fn next(&mut self) -> Result<T> {
        self.0
            .next()
            .await
            .unwrap_or_else(|| Err(Error::Value("subscription ended".into())))
    }
}

impl Database {
    /// Re-evaluate a synchronous, read-only computation whenever one of the
    /// tables it touched changes. All reads share a single SQLite snapshot.
    pub fn watch<T, F>(&self, read: F) -> Subscription<T>
    where
        T: PartialEq + Clone + Send + 'static,
        F: Fn(&Database) -> Result<T> + Send + Sync + 'static,
    {
        let db = self.clone();
        let reader = Arc::new(read);
        let state = (self.observe(), Dependencies::default(), None::<T>);
        let values = stream::try_unfold(state, move |(mut changes, mut deps, last)| {
            let db = db.clone();
            let reader = reader.clone();
            async move {
                loop {
                    // Check PRAGMA data_version only while the stream has demand.
                    let external = if last.is_some() {
                        match tokio::time::timeout(Duration::from_millis(500), changes.changed())
                            .await
                        {
                            Ok(Ok(())) => false,
                            Ok(Err(_)) => return Ok(None),
                            Err(_) => true,
                        }
                    } else {
                        false
                    };
                    let f = reader.clone();
                    let (updated, value) = db
                        .run(move |db| {
                            let result = db.refresh(&mut deps, external, |db| f(db))?;
                            Ok((deps, result))
                        })
                        .await?;
                    deps = updated;
                    if let Some(value) = value
                        && last.as_ref() != Some(&value)
                    {
                        return Ok(Some((value.clone(), (changes, deps, Some(value)))));
                    }
                }
            }
        });
        Subscription(values.boxed())
    }
}
