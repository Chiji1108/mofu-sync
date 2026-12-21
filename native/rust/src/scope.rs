use crate::{
    Actor, ActorKind, Client, Database, Error, Query, Record, Result, SqlValue, Subscription, Table,
};
use std::sync::Arc;

#[derive(Clone)]
pub(crate) struct ScopeKey {
    pub kind: ActorKind,
    pub id: Arc<str>,
}

pub(crate) fn validate_id(id: &str) -> Result<()> {
    if matches!(id, "" | "." | "..") || id.contains('\0') {
        return Err(Error::Value("invalid sync actor id".into()));
    }
    Ok(())
}

impl ScopeKey {
    pub(crate) fn validate<R>(&self, table: Table<R>) -> Result<()> {
        if table.actor != Some(self.kind.name()) {
            return Err(Error::Schema(format!(
                "{} is outside the {} scope",
                table.name,
                self.kind.name()
            )));
        }
        Ok(())
    }
}

/// One actor's local rows, with a network handle when created from a client.
#[derive(Clone)]
pub struct Scope {
    db: Database,
    actor: Option<Actor>,
    pub(crate) key: ScopeKey,
}

/// Implemented by the local database and its optional network client.
/// The generated trait adds a named accessor per actor.
pub trait Scoped {
    fn scope(&self, kind: ActorKind, id: &str) -> Result<Scope>;
}

impl Scoped for Database {
    fn scope(&self, kind: ActorKind, id: &str) -> Result<Scope> {
        validate_id(id)?;
        self.projection(kind)?;
        Ok(Scope {
            db: self.clone(),
            actor: None,
            key: ScopeKey {
                kind,
                id: id.into(),
            },
        })
    }
}

impl Scoped for Client {
    fn scope(&self, kind: ActorKind, id: &str) -> Result<Scope> {
        let actor = self.actor(kind, id)?;
        let mut scope = actor.db().scope(kind, id)?;
        scope.actor = Some(actor);
        Ok(scope)
    }
}

impl Scope {
    pub fn id(&self) -> &str {
        &self.key.id
    }
    pub fn kind(&self) -> ActorKind {
        self.key.kind
    }
    pub fn actor(&self) -> Result<&Actor> {
        self.actor
            .as_ref()
            .ok_or_else(|| Error::Value("create this scope from a Client to synchronize it".into()))
    }
    pub fn partition<R>(
        &self,
        table: Table<R>,
        value: impl Into<SqlValue>,
    ) -> Result<crate::Partition> {
        self.actor()?.partition(table, value)
    }
    pub async fn load_keys<R: Record>(
        &self,
        table: Table<R>,
        keys: impl IntoIterator<Item = crate::Key<R>>,
    ) -> Result<()> {
        self.actor()?.load_keys(table, keys).await
    }
    pub async fn hold(&self, interval: std::time::Duration) -> Result<()> {
        self.actor()?.hold(interval).await
    }
    #[cfg(feature = "realtime")]
    pub async fn hold_realtime(&self, interval: std::time::Duration) -> Result<()> {
        self.actor()?.hold_realtime(interval).await
    }
    pub async fn sync(&self) -> Result<()> {
        self.actor()?.sync().await
    }

    pub async fn sync_with_retries(&self, retries: u32) -> Result<()> {
        self.actor()?.sync_with_retries(retries).await
    }

    /// Raw SQL through the underlying connection must bind the actor id explicitly.
    pub fn database(&self) -> &Database {
        &self.db
    }
    pub fn from<R: Record>(&self, table: Table<R>) -> Query<R> {
        let mut query = self.db.from(table);
        query.scope = Some(self.key.clone());
        query
    }
    pub fn insert<R: Record>(&self, table: Table<R>, row: &R) -> Result<()> {
        self.key.validate(table)?;
        let mut values = row.values()?;
        let index = table
            .columns
            .iter()
            .position(|&c| c == self.kind().name())
            .ok_or_else(|| Error::Schema("missing actor column".into()))?;
        match values.get(index) {
            Some(SqlValue::Null) => values[index] = SqlValue::Text(self.id().to_owned()),
            Some(SqlValue::Text(id)) if id == self.id() => (),
            _ => return Err(Error::Value("cannot insert into a different actor".into())),
        }
        self.db.insert_values(table, values)
    }
    pub fn fetch<T>(&self, read: impl FnOnce(&Self) -> Result<T>) -> Result<T> {
        self.db.fetch(|_| read(self))
    }
    pub fn watch<T, F>(&self, read: F) -> Subscription<T>
    where
        T: PartialEq + Clone + Send + 'static,
        F: Fn(&Self) -> Result<T> + Send + Sync + 'static,
    {
        let scope = self.clone();
        self.db.watch(move |_| read(&scope))
    }
    pub fn transaction<T>(&self, body: impl FnOnce(&Self) -> Result<T>) -> Result<T> {
        self.db.transaction(|_| body(self))
    }
    pub fn atomic<T>(&self, body: impl FnOnce(&Self) -> Result<T>) -> Result<T> {
        self.db.atomic(self.kind(), self.id(), |_| body(self))
    }
}
