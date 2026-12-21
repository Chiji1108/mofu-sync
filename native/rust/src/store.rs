use crate::observe::{Dependencies, Tracker};
use crate::{ActorKind, Error, ReplicaOptions, Result, Schema, SqlRow};
use parking_lot::ReentrantMutex;
use rusqlite::{Connection, OptionalExtension, Params, Transaction, TransactionBehavior, params};
use serde::Deserialize;
use serde_json::{Value as Json, json};
use std::{
    collections::{HashMap, HashSet},
    path::Path,
    sync::Arc,
    time::Duration,
};
use tokio::sync::watch;

macro_rules! sql {
    ($name:literal) => {
        include_str!(concat!("../../sql/mofu/", $name, ".sql")).trim()
    };
}
fn parts(script: &str) -> impl Iterator<Item = &str> {
    script.split("\n-- next\n")
}

#[derive(Clone)]
pub struct Database {
    inner: Arc<ReentrantMutex<Storage>>,
    changes: watch::Sender<u64>,
}
struct Storage {
    db: Connection,
    tracker: Tracker,
    has_sync_storage: bool,
    projections: HashMap<String, Projection>,
    plans: Vec<Plan>,
}

fn schema_version(db: &Connection) -> rusqlite::Result<i64> {
    db.query_row("PRAGMA schema_version", [], |row| row.get(0))
}
struct Plan {
    kind: String,
    look: String,
    delete: String,
    update: Option<String>,
    insert: String,
}
#[derive(Clone)]
pub(crate) struct Projection {
    pub digest: String,
    pub tables: HashMap<String, Json>,
    pub blobs: HashMap<String, HashSet<String>>,
}
pub(crate) fn text<'a>(v: &'a Json, key: &str) -> Result<&'a str> {
    v.get(key)
        .and_then(|v| v.as_str())
        .ok_or_else(|| Error::Value(format!("expected text for {key}")))
}
pub(crate) fn list<'a>(v: &'a Json, key: &str) -> Result<&'a [Json]> {
    v.get(key)
        .and_then(|v| v.as_array())
        .map(|v| v.as_slice())
        .ok_or_else(|| Error::Value(format!("expected array for {key}")))
}

fn projections(schema: &Json) -> Result<HashMap<String, Projection>> {
    let mut defs = HashMap::new();
    for d in list(schema, "definitions")? {
        if d["format"] != 1 {
            return Err(Error::Schema("unsupported contract version".into()));
        }
        let mut def = Projection {
            digest: text(d, "digest")?.into(),
            tables: HashMap::new(),
            blobs: HashMap::new(),
        };
        for t in list(&d["manifest"], "tables")? {
            let name = text(t, "name")?;
            let mut blobs = HashSet::new();
            for c in list(t, "columns")? {
                if c["type"] == "blob" {
                    blobs.insert(text(c, "name")?.to_owned());
                }
            }
            def.tables.insert(name.into(), t.clone());
            def.blobs.insert(name.into(), blobs);
        }
        defs.insert(text(&d["manifest"], "actor")?.into(), def);
    }
    Ok(defs)
}

fn migrate(db: &Connection, schema: &Json) -> Result<()> {
    for s in parts(sql!("catalog")) {
        db.execute(s, [])?;
    }
    let migrations = list(schema, "migrations")?;
    let mut query = db.prepare("SELECT name,checksum FROM mofu_migrations ORDER BY name")?;
    let mut rows = query.query([])?;
    let mut n = 0;
    while let Some(row) = rows.next()? {
        let name: String = row.get(0)?;
        let checksum: String = row.get(1)?;
        if !migrations
            .get(n)
            .is_some_and(|m| m["name"] == name && m["checksum"] == checksum)
        {
            return Err(Error::Schema(format!(
                "newer or different migration at {name}"
            )));
        }
        n += 1;
    }
    let owned = db
        .prepare(sql!("owned"))?
        .query_map([], |r| r.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for trigger in owned {
        db.execute(&trigger, [])?;
    }
    for step in &migrations[n..] {
        let adopt = if let Some(baseline) = step.get("baseline") {
            let action: String =
                db.query_row(sql!("adopt"), [baseline.to_string()], |row| row.get(0))?;
            match action.as_str() {
                "adopt" => true,
                "create" => false,
                _ => {
                    return Err(Error::Schema(
                        "existing database differs from the import baseline".into(),
                    ));
                }
            }
        } else {
            false
        };
        if !adopt {
            for s in list(step, "statements")? {
                db.execute(
                    s.as_str()
                        .ok_or_else(|| Error::Schema("expected SQL in migration".into()))?,
                    [],
                )?;
            }
        }
        db.execute(
            sql!("migrate"),
            [text(step, "name")?, text(step, "checksum")?],
        )?;
    }
    Ok(())
}

fn render(source: &str, row: &rusqlite::Row<'_>) -> Result<String> {
    let mut sql = String::new();
    let mut rest = source;
    while let Some((prefix, tail)) = rest.split_once("{{") {
        sql += prefix;
        let (key, next) = tail
            .split_once("}}")
            .ok_or_else(|| Error::Schema("invalid SQL template".into()))?;
        sql += &row.get::<_, String>(key)?;
        rest = next;
    }
    sql += rest;
    Ok(sql)
}

fn install(db: &Connection, schema: Schema, identity: &str) -> Result<StorageParts> {
    let config: Json = serde_json::from_str(schema.0)?;
    if config["schema"]["version"] != 1 {
        return Err(Error::Schema("unsupported version".into()));
    }
    let defs = projections(&config)?;
    let last = list(&config, "migrations")?
        .last()
        .ok_or_else(|| Error::Schema("generate a migration first".into()))?;
    let revision = text(last, "checksum")?;
    let existing: bool = db.query_row(
        "SELECT EXISTS (SELECT 1 FROM sqlite_schema WHERE name='mofu_catalog')",
        [],
        |r| r.get(0),
    )?;
    let mut has_sync_storage = !defs.is_empty();
    if existing {
        let (abi, account, active): (i64, String, bool) = db.query_row(
            "SELECT abi,account,client<>'' FROM mofu_catalog,mofu_client",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )?;
        has_sync_storage |= active;
        if abi != 1 {
            return Err(Error::Schema("unknown storage version".into()));
        }
        if !account.is_empty() && !identity.is_empty() && identity != account {
            return Err(Error::DifferentAccount);
        }
    } else if db
        .prepare("SELECT 1 FROM sqlite_schema WHERE name GLOB 'mofu_*'")?
        .exists([])?
    {
        return Err(Error::Schema(
            "unrecognized Mofu storage. Choose a separate file".into(),
        ));
    }
    migrate(db, &config)?;
    let client = if has_sync_storage {
        uuid::Uuid::new_v4().to_string()
    } else {
        String::new()
    };
    let mut claim = parts(sql!("claim"));
    db.execute(claim.next().unwrap(), [&client, identity])?;
    db.execute(claim.next().unwrap(), [identity])?;
    let plans = if has_sync_storage {
        install_sync(db, schema)?
    } else {
        Vec::new()
    };
    let observers = db
        .prepare(sql!("observe"))?
        .query_map([schema.0], |r| r.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for trigger in observers {
        db.execute(&trigger, [])?;
    }
    db.execute(
        "INSERT OR REPLACE INTO mofu_catalog VALUES(1,1,?)",
        [revision],
    )?;
    Ok(StorageParts {
        projections: defs,
        plans,
        has_sync_storage,
    })
}

struct StorageParts {
    projections: HashMap<String, Projection>,
    plans: Vec<Plan>,
    has_sync_storage: bool,
}

fn install_sync(db: &Connection, schema: Schema) -> Result<Vec<Plan>> {
    for s in parts(sql!("schema")) {
        db.execute(s, [])?;
    }
    for s in parts(sql!("define")) {
        if s.contains("?1") {
            db.execute(s, [schema.0])?;
        } else {
            db.execute(s, [])?;
        }
    }
    db.execute(
        &format!("CREATE VIEW mofu_columns AS {}", sql!("columns")),
        [],
    )?;
    if let Some(error) = db
        .query_row(sql!("validate"), [], |r| r.get::<_, String>(0))
        .optional()?
    {
        return Err(Error::Schema(error));
    }
    for s in [
        sql!("capture"),
        sql!("confirm"),
        sql!("writes"),
        sql!("replay"),
    ] {
        db.execute(s, [])?;
    }
    let mut plans = Vec::new();
    let mut triggers = Vec::new();
    let mut query = db.prepare(sql!("plan"))?;
    let mut rows = query.query([])?;
    while let Some(row) = rows.next()? {
        let name: String = row.get("tbl")?;
        if db
            .prepare(&render(sql!("check-existing"), row)?)?
            .exists([])?
        {
            return Err(Error::Schema(format!(
                "{name} has rows naming an actor already. Assign it after opening Mofu."
            )));
        }
        for trigger in parts(sql!("triggers")) {
            triggers.push(render(trigger, row)?);
        }
        plans.push(Plan {
            kind: row.get("kind")?,
            look: render(sql!("look"), row)?,
            delete: render(sql!("show-delete"), row)?,
            update: row
                .get::<_, Option<String>>("updates")?
                .map(|_| render(sql!("show-update"), row))
                .transpose()?,
            insert: render(sql!("show-insert"), row)?,
        });
    }
    for trigger in triggers {
        db.execute(&trigger, [])?;
    }
    Ok(plans)
}

impl Database {
    pub fn open(path: impl AsRef<Path>, schema: Schema, identity: &str) -> Result<Self> {
        Self::from_connection(Connection::open(path)?, schema, identity)
    }
    pub fn open_with_options(
        path: impl AsRef<Path>,
        schema: Schema,
        identity: &str,
        options: ReplicaOptions,
    ) -> Result<Self> {
        Self::from_connection_with_options(Connection::open(path)?, schema, identity, options)
    }
    pub fn in_memory(schema: Schema, identity: &str) -> Result<Self> {
        Self::from_connection(Connection::open_in_memory()?, schema, identity)
    }
    pub fn from_connection(db: Connection, schema: Schema, identity: &str) -> Result<Self> {
        Self::from_connection_with_options(db, schema, identity, ReplicaOptions::default())
    }
    pub fn from_connection_with_options(
        mut db: Connection,
        schema: Schema,
        identity: &str,
        options: ReplicaOptions,
    ) -> Result<Self> {
        db.busy_timeout(Duration::from_secs(5))?;
        db.query_row("PRAGMA journal_mode=WAL", [], |_| Ok(()))?;
        db.pragma_update(None, "foreign_keys", true)?;
        let tx = Transaction::new_unchecked(&db, TransactionBehavior::Immediate)?;
        let StorageParts {
            projections,
            plans,
            has_sync_storage,
        } = install(&tx, schema, identity)?;
        if has_sync_storage {
            options.bind(&tx, || restart(&tx, &plans))?;
        }
        tx.commit()?;
        let tracker = Tracker::install(&mut db)?;
        let inner = Arc::new(ReentrantMutex::new(Storage {
            db,
            tracker,
            has_sync_storage,
            projections,
            plans,
        }));
        Ok(Self {
            inner,
            changes: watch::channel(0).0,
        })
    }
    pub(crate) fn projection(&self, kind: ActorKind) -> Result<Projection> {
        self.named_projection(kind.name())
    }
    pub(crate) fn named_projection(&self, kind: &str) -> Result<Projection> {
        self.inner
            .lock()
            .projections
            .get(kind)
            .cloned()
            .ok_or_else(|| Error::Schema(format!("unknown actor {kind}")))
    }
    pub fn observe(&self) -> watch::Receiver<u64> {
        self.changes.subscribe()
    }
    pub fn notify(&self) {
        self.changes.send_modify(|n| *n = n.wrapping_add(1));
    }
    /// Run a group of SQLite operations on a blocking worker.
    pub async fn run<T: Send + 'static>(
        &self,
        f: impl FnOnce(&Self) -> Result<T> + Send + 'static,
    ) -> Result<T> {
        let db = self.clone();
        tokio::task::spawn_blocking(move || f(&db)).await?
    }
    pub(crate) fn depend_on(&self, tables: &[&str]) {
        self.inner.lock().tracker.depend_on(tables);
    }

    pub fn sql(&self, sql: &str, args: impl Params + Clone) -> Result<Vec<SqlRow>> {
        let storage = self.inner.lock();
        let _guard = storage.tracker.application(&storage.db)?;
        // Only a profiled read needs to bind the arguments a second time.
        let trace = storage
            .tracker
            .profiling()
            .then(|| (args.clone(), std::time::Instant::now()));
        // A cached statement would miss authorizer reads when a later
        // subscription executes an already compiled SELECT.
        let mut stmt = storage.db.prepare(sql)?;
        if !stmt.readonly() {
            return Err(Error::ReadOnly);
        }
        let rows = Self::rows(&mut stmt, args)?;
        if let Some((parameters, start)) = trace {
            let duration = start.elapsed();
            let plan = if stmt.is_explain() == 0 {
                crate::profile::explain(&storage.db, sql, parameters)?
            } else {
                vec![]
            };
            storage.tracker.record(crate::QueryTrace {
                sql: sql.into(),
                parameter_count: stmt.parameter_count(),
                row_count: rows.len(),
                duration,
                plan,
            });
        }
        Ok(rows)
    }
    /// Execute a mutation with RETURNING. A read request cannot upgrade its snapshot to a write.
    pub fn returning(&self, sql: &str, args: impl Params) -> Result<Vec<SqlRow>> {
        self.with_write(|db| {
            let storage = db.inner.lock();
            let _guard = storage.tracker.application(&storage.db)?;
            let mut stmt = storage.db.prepare(sql)?;
            if stmt.readonly() || stmt.column_count() == 0 {
                return Err(Error::Value("expected a write with RETURNING".into()));
            }
            Self::rows(&mut stmt, args)
        })
    }
    fn rows(stmt: &mut rusqlite::Statement<'_>, args: impl Params) -> Result<Vec<SqlRow>> {
        let names: Vec<_> = stmt.column_names().map(str::to_owned).collect();
        let rows = stmt.query_map(args, |row| {
            Ok(SqlRow {
                columns: names.clone(),
                values: (0..names.len())
                    .map(|i| row.get(i))
                    .collect::<rusqlite::Result<_>>()?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }
    pub fn execute(&self, sql: &str, args: impl Params) -> Result<usize> {
        let storage = self.inner.lock();
        if storage.tracker.active() {
            return Err(Error::ReadOnly);
        }
        let _guard = storage.tracker.application(&storage.db)?;
        let watch_ddl = storage.db.is_autocommit() && self.changes.receiver_count() > 0;
        let before = watch_ddl.then(|| schema_version(&storage.db)).transpose()?;
        let changed = storage.db.execute(sql, args)?;
        if storage.db.is_autocommit()
            && (changed > 0
                || before.is_some_and(|cookie| schema_version(&storage.db).ok() != Some(cookie)))
        {
            self.notify();
        }
        Ok(changed)
    }
    /// Run a single read-only request with timings and query plans.
    /// The trace does not record the values of bound parameters.
    pub fn profile<T>(
        &self,
        read: impl FnOnce(&Self) -> Result<T>,
    ) -> Result<crate::QueryProfile<T>> {
        let storage = self.inner.lock();
        let tx = Transaction::new_unchecked(&storage.db, TransactionBehavior::Deferred)?;
        let profile = storage.tracker.profile(|| read(self))?;
        tx.commit()?;
        Ok(profile)
    }
    /// Evaluate one read-only request without taking the WAL writer lock.
    pub fn fetch<T>(&self, read: impl FnOnce(&Self) -> Result<T>) -> Result<T> {
        let storage = self.inner.lock();
        if storage.tracker.active() {
            return read(self);
        }
        let tx = Transaction::new_unchecked(&storage.db, TransactionBehavior::Deferred)?;
        let (value, _) = storage.tracker.track(|| read(self))?;
        tx.commit()?;
        Ok(value)
    }

    pub(crate) fn refresh<T>(
        &self,
        deps: &mut Dependencies,
        external: bool,
        read: impl FnOnce(&Self) -> Result<T>,
    ) -> Result<Option<T>> {
        let storage = self.inner.lock();
        let version = storage
            .db
            .query_row("PRAGMA data_version", [], |row| row.get(0))?;
        if external && deps.data_version == Some(version) {
            return Ok(None);
        }
        deps.data_version = Some(version);
        let tx = Transaction::new_unchecked(&storage.db, TransactionBehavior::Deferred)?;
        let versions = tx
            .prepare_cached("SELECT name, revision FROM mofu_versions")?
            .query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
            })?
            .collect::<rusqlite::Result<HashMap<_, _>>>()?;
        // COUNT(*) can report a view's underlying tables without reporting
        // the view itself, so include the schema in every dependency set.
        let schema = schema_version(&tx)?;
        if deps
            .tables
            .as_ref()
            .is_some_and(|prev| prev.iter().all(|(name, v)| versions.get(name) == Some(v)))
            && deps.schema == Some(schema)
        {
            tx.commit()?;
            return Ok(None);
        }
        let (value, tables) = storage.tracker.track(|| read(self))?;
        let mut tracked = versions;
        tracked.retain(|name, _| tables.contains(name));
        deps.schema = Some(schema);
        deps.tables = if tracked.len() == tables.len() {
            Some(tracked)
        } else {
            // SQLite reports both a view and its base tables. A view can
            // change on DDL. Untracked base tables need every commit.
            let views = tx
                .prepare("SELECT name FROM main.sqlite_schema WHERE type='view'")?
                .query_map([], |r| r.get::<_, String>(0))?
                .collect::<rusqlite::Result<HashSet<_>>>()?;
            if !tracked.is_empty()
                && tables
                    .iter()
                    .all(|name| tracked.contains_key(name) || views.contains(name))
            {
                Some(tracked)
            } else {
                None
            }
        };
        tx.commit()?;
        Ok(Some(value))
    }
    pub fn transaction<T>(&self, body: impl FnOnce(&Database) -> Result<T>) -> Result<T> {
        self.commit(|storage| {
            let _guard = storage.tracker.application(&storage.db)?;
            body(self)
        })
    }
    /// Hold a single write transaction, including when called from a scoped write.
    pub(crate) fn with_write<T>(&self, body: impl FnOnce(&Database) -> Result<T>) -> Result<T> {
        let storage = self.inner.lock();
        if storage.tracker.active() {
            return Err(Error::ReadOnly);
        }
        if storage.db.is_autocommit() {
            self.transaction(body)
        } else {
            body(self)
        }
    }
    fn commit<T>(&self, body: impl FnOnce(&Storage) -> Result<T>) -> Result<T> {
        let storage = self.inner.lock();
        let tx = Transaction::new_unchecked(&storage.db, TransactionBehavior::Immediate)?;
        let changes = storage.db.total_changes();
        let before = (self.changes.receiver_count() > 0)
            .then(|| schema_version(&tx))
            .transpose()?;
        let value = body(&storage)?;
        let changed = storage.db.total_changes() != changes
            || (before.is_some() && before != Some(schema_version(&tx)?));
        tx.commit()?;
        if changed {
            self.notify();
        }
        Ok(value)
    }
    pub fn atomic<T>(
        &self,
        kind: ActorKind,
        id: &str,
        body: impl FnOnce(&Database) -> Result<T>,
    ) -> Result<T> {
        crate::scope::validate_id(id)?;
        self.projection(kind)?;
        self.transaction(|tx| {
            tx.execute(sql!("atomic"), [format!("{}/{id}", kind.name())])?;
            let output = body(tx)?;
            tx.execute("DELETE FROM mofu_atomic", [])?;
            Ok(output)
        })
    }
    pub(crate) fn has_sync_storage(&self) -> bool {
        self.inner.lock().has_sync_storage
    }
    pub fn failures(&self) -> Result<Vec<FailedChange>> {
        if !self.has_sync_storage() {
            return Ok(Vec::new());
        }
        self.sql(
            "SELECT json_set(outcome,'$.id',id) FROM mofu_outcomes ORDER BY id",
            [],
        )?
        .into_iter()
        .map(|row| Ok(serde_json::from_str(&row.decode::<String>(0)?)?))
        .collect()
    }
    pub fn acknowledge(&self, id: i64) -> Result<()> {
        if !self.has_sync_storage() {
            return Ok(());
        }
        self.execute("DELETE FROM mofu_outcomes WHERE id=?", [id])?;
        Ok(())
    }
}

#[derive(Debug, Deserialize, Clone, PartialEq, Eq)]
pub struct Pending {
    pub count: u64,
    pub uploads: u64,
    pub version: Option<u64>,
    pub(crate) last: u64,
}
#[derive(Debug, Deserialize, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Failure {
    Rejected,
    RowDeleted,
    NotSent,
    Unknown,
}
#[derive(Debug, Deserialize, Clone, PartialEq)]
pub struct FailedChange {
    pub id: i64,
    pub actor: String,
    pub table: String,
    pub change: String,
    pub key: Json,
    pub values: Json,
    pub failure: Failure,
    pub reason: Option<String>,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct HeldRange {
    pub after: u64,
    pub through: Option<u64>,
}

fn apply(db: &Connection, installed: &[Plan], name: &str, mode: &str, info: &Json) -> Result<()> {
    let kind = name.split('/').next().unwrap_or_default();
    let plans = || installed.iter().filter(|p| p.kind == kind);
    let mut begin = parts(sql!("begin"));
    db.execute(begin.next().unwrap(), [])?;
    db.execute(begin.next().unwrap(), [name, mode, &info.to_string()])?;
    for s in parts(sql!("answer")) {
        db.execute(s, [])?;
    }
    if mode == "page" {
        db.execute(sql!("ranges"), [])?;
    }
    for p in plans() {
        db.execute(&p.look, [])?;
    }
    for s in parts(sql!("apply")) {
        if let Err(e) = db.execute(s, []) {
            if e.to_string().contains("mofu: out of step") {
                return Err(Error::OutOfStep);
            }
            return Err(e.into());
        }
    }
    for p in plans().rev() {
        db.execute(&p.delete, [])?;
    }
    for p in plans() {
        if let Some(s) = &p.update {
            db.execute(s, [])?;
        }
        db.execute(&p.insert, [])?;
    }
    for s in parts(sql!("finish")) {
        db.execute(s, [])?;
    }
    Ok(())
}
fn restart(db: &Connection, plans: &[Plan]) -> Result<()> {
    let names = db
        .prepare("SELECT name FROM mofu_actors")?
        .query_map([], |r| r.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for name in names {
        apply(db, plans, &name, "copy", &json!({}))?;
    }
    db.execute(sql!("file-restore"), [])?;
    db.execute(
        "UPDATE mofu_client SET client=?",
        [uuid::Uuid::new_v4().to_string()],
    )?;
    Ok(())
}
impl Database {
    pub(crate) fn pending(&self, name: &str) -> Result<Pending> {
        let state: String = self
            .inner
            .lock()
            .db
            .query_row(sql!("pending"), [name], |r| r.get(0))?;
        Ok(serde_json::from_str(&state)?)
    }
    pub(crate) fn needs_send(&self, name: &str) -> Result<bool> {
        let storage = self.inner.lock();
        let mut check = storage.db.prepare_cached("SELECT EXISTS(SELECT 1 FROM mofu_outbox WHERE actor=?1) OR EXISTS(SELECT 1 FROM mofu_files WHERE actor=?1 AND made AND state<>'stored' AND state='unsent')")?;
        Ok(check.query_row([name], |row| row.get(0))?)
    }
    pub(crate) fn waiting(&self, name: &str, seq: u64) -> Result<bool> {
        Ok(self
            .inner
            .lock()
            .db
            .prepare(sql!("still-pending"))?
            .exists(params![name, seq as i64])?)
    }
    #[cfg(feature = "realtime")]
    pub(crate) fn account(&self) -> Result<String> {
        Ok(self
            .inner
            .lock()
            .db
            .query_row("SELECT account FROM mofu_client", [], |r| r.get(0))?)
    }
    pub(crate) fn hello(&self, name: &str) -> Result<Json> {
        self.commit(|s| {
            let mut queries = parts(sql!("hello"));
            s.db.execute(queries.next().unwrap(), [name])?;
            s.db.execute(queries.next().unwrap(), [name])?;
            let raw: String =
                s.db.query_row(queries.next().unwrap(), [name], |r| r.get(0))?;
            Ok(serde_json::from_str(&raw)?)
        })
    }
    pub(crate) fn batch(&self, name: &str) -> Result<Option<Json>> {
        self.commit(|s| {
            let mut queries = parts(sql!("batch"));
            s.db.execute(queries.next().unwrap(), [name])?;
            let data: Option<String> =
                s.db.query_row(queries.next().unwrap(), [name], |r| r.get(0))
                    .optional()?;
            Ok(data.map(|raw| serde_json::from_str(&raw)).transpose()?)
        })
    }
    pub(crate) fn restore(&self) -> Result<()> {
        if !self.has_sync_storage() {
            return Ok(());
        }
        self.commit(|s| restart(&s.db, &s.plans))
    }
    pub(crate) fn remove(&self, name: &str, discard: bool) -> Result<()> {
        self.commit(|s| {
            let p = self.pending(name)?;
            if !discard && (p.count > 0 || p.uploads > 0) {
                return Err(Error::Pending {
                    writes: p.count,
                    uploads: p.uploads,
                });
            }
            s.db.execute(
                "INSERT OR IGNORE INTO mofu_actors(name,last_batch) SELECT ?,seq FROM mofu_client",
                [name],
            )?;
            apply(&s.db, &s.plans, name, "remove", &json!({}))
        })
    }
    pub(crate) fn ranges(
        &self,
        name: &str,
        table: &str,
        partition: &Json,
    ) -> Result<Vec<HeldRange>> {
        let data: String = self.inner.lock().db.query_row(
            sql!("range"),
            [name, table, &partition.to_string()],
            |r| r.get(0),
        )?;
        Ok(serde_json::from_str::<Vec<(u64, Option<u64>)>>(&data)?
            .into_iter()
            .map(|(after, through)| HeldRange { after, through })
            .collect())
    }
    pub(crate) fn receive(
        &self,
        name: &str,
        mode: &str,
        info: Json,
        rows: Json,
        more: bool,
    ) -> Result<()> {
        self.commit(|s| {
            let cursor: Option<i64> =
                s.db.query_row("SELECT cursor FROM mofu_actors WHERE name=?", [name], |r| {
                    r.get(0)
                })
                .optional()?
                .ok_or(Error::OutOfStep)?;
            if mode == "changes" && cursor != info["after"].as_i64()
                || mode == "page" && cursor != info["version"].as_i64()
            {
                return Err(Error::OutOfStep);
            }
            s.db.execute(sql!("stage"), [name, &rows.to_string()])?;
            if !more {
                apply(&s.db, &s.plans, name, mode, &info)?;
            }
            Ok(())
        })
        .map_err(|error| match error {
            Error::Sqlite(ref e)
                if e.sqlite_error_code() == Some(rusqlite::ErrorCode::ConstraintViolation) =>
            {
                Error::LocalConflict
            }
            other => other,
        })
    }
}
