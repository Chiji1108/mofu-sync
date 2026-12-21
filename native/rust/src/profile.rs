use crate::{Result, Scope};
use rusqlite::{Connection, Params};
use std::time::Duration;

/// SQLite's diagnostic tree. Detail text depends on the SQLite build.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PlanStep {
    pub id: i64,
    pub parent: i64,
    pub detail: String,
}

#[derive(Debug, Clone)]
pub struct QueryTrace {
    pub sql: String,
    pub parameter_count: usize,
    pub row_count: usize,
    pub duration: Duration,
    pub plan: Vec<PlanStep>,
}

#[derive(Debug)]
pub struct QueryProfile<T> {
    pub value: T,
    pub statements: Vec<QueryTrace>,
}

pub(crate) fn explain(db: &Connection, sql: &str, args: impl Params) -> Result<Vec<PlanStep>> {
    let mut stmt = db.prepare(&format!("EXPLAIN QUERY PLAN {sql}"))?;
    let rows = stmt.query_map(args, |row| {
        Ok(PlanStep {
            id: row.get(0)?,
            parent: row.get(1)?,
            detail: row.get(3)?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

impl Scope {
    pub fn profile<T>(&self, read: impl FnOnce(&Self) -> Result<T>) -> Result<QueryProfile<T>> {
        self.database().profile(|_| read(self))
    }
}
