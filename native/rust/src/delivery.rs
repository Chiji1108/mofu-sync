use crate::{Actor, Error, FailedChange, Record, Result, Scope, SqlValue, Subscription, Table};
use rusqlite::{params, params_from_iter};
use serde::Deserialize;

/// A generated row key, excluding the actor id even for a composite key.
#[derive(Debug, Clone)]
pub struct Key<R> {
    values: std::result::Result<Vec<SqlValue>, String>,
    pub(crate) table: Table<R>,
}
impl<R> Key<R> {
    pub fn new(table: Table<R>, values: Vec<Result<SqlValue>>) -> Self {
        Self {
            values: values
                .into_iter()
                .collect::<Result<Vec<_>>>()
                .map_err(|e| e.to_string()),
            table,
        }
    }
    pub(crate) fn values(&self, table: Table<R>) -> Result<Vec<SqlValue>> {
        let values = self.values.clone().map_err(Error::Value)?;
        if self.table.name != table.name
            || values.is_empty()
            || values.contains(&SqlValue::Null)
            || values.len()
                != table
                    .key
                    .iter()
                    .filter(|c| Some(**c) != table.actor)
                    .count()
        {
            return Err(Error::Value("expected complete row key".into()));
        }
        Ok(values)
    }
}

impl Actor {
    pub async fn load_keys<R: Record>(
        &self,
        table: Table<R>,
        keys: impl IntoIterator<Item = Key<R>>,
    ) -> Result<()> {
        let keys = keys
            .into_iter()
            .map(|k| k.values(table))
            .collect::<Result<_>>()?;
        self.load_rows(table, keys).await
    }
}

#[derive(Debug, Clone, Deserialize, PartialEq)]
pub struct RecordStatus {
    pub pending: u64,
    pub arrival: Option<u64>,
    pub failures: Vec<FailedChange>,
}

impl RecordStatus {
    /// An absent record may be outside held pages. Absence does not
    /// establish that a delete has been confirmed.
    pub fn is_confirmed(&self) -> bool {
        self.pending == 0 && self.arrival.is_some()
    }
}

impl Scope {
    pub fn status<R: Record>(&self, table: Table<R>, key: &Key<R>) -> Result<RecordStatus> {
        if table.actor != Some(self.kind().name()) {
            return Err(Error::Value("table outside actor scope".into()));
        }
        let keys = key.values(table)?;
        let sql = include_str!("../../sql/mofu/record.sql")
            .replace("{{keys}}", &vec!["?"; keys.len()].join(","));
        let mut args = vec![
            SqlValue::Text(format!("{}/{}", self.kind().name(), self.id())),
            SqlValue::Text(table.name.into()),
        ];
        args.extend(keys);
        let rows = self.database().sql(&sql, params_from_iter(args))?;
        let row = rows
            .first()
            .ok_or_else(|| Error::Value("expected record status".into()))?;
        Ok(serde_json::from_str(&row.decode::<String>(0)?)?)
    }

    pub fn watch_status<R: Record>(
        &self,
        table: Table<R>,
        key: Key<R>,
    ) -> Subscription<RecordStatus> {
        self.watch(move |db| db.status(table, &key))
    }

    /// Apply a correction and consume one issue in the same local transaction.
    /// Returns false when another handler already dealt with this issue.
    pub fn resolve(
        &self,
        issue: &FailedChange,
        correct: impl FnOnce(&Self) -> Result<()>,
    ) -> Result<bool> {
        if issue.actor != format!("{}/{}", self.kind().name(), self.id()) {
            return Err(Error::Value(
                "the failed change belongs to another actor".into(),
            ));
        }
        self.transaction(|tx| {
            let rows=tx.database().sql("SELECT json_set(outcome,'$.id',id) FROM mofu_outcomes WHERE id=? AND outcome ->> 'actor'=?",params![issue.id,issue.actor])?;
            let Some(row)=rows.first() else{return Ok(false)};
            if &serde_json::from_str::<FailedChange>(&row.decode::<String>(0)?)? != issue{
                return Err(Error::Value("different failure".into()))
            }
            tx.database().execute("DELETE FROM mofu_outcomes WHERE id=?",[issue.id])?;
            correct(tx)?;
            Ok(true)
        })
    }
}
