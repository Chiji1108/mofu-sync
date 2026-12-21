use crate::query::quote;
use crate::scope::ScopeKey;
use crate::{Column, Database, Error, Key, Record, Result, Scope, SqlValue, Table, ValueCodec};
use rusqlite::params_from_iter;
use std::collections::BTreeMap;

/// A generated input supplies the required values. Omit a column to keep its
/// value on conflict, or set an optional column to None to write SQL NULL.
#[derive(Clone, Debug)]
pub struct Input<R> {
    table: Table<R>,
    values: BTreeMap<&'static str, std::result::Result<SqlValue, String>>,
}

impl<R: Record> Input<R> {
    pub fn new(table: Table<R>) -> Self {
        Self {
            table,
            values: BTreeMap::new(),
        }
    }
    #[must_use]
    pub fn set<T: ValueCodec>(mut self, column: Column<R, T>, value: T) -> Self {
        self.values
            .insert(column.name, value.sql_value().map_err(|e| e.to_string()));
        self
    }
    /// Validate a form locally. A scope supplies the actor at write time.
    pub fn validate(&self) -> Result<()> {
        for (&name, value) in &self.values {
            if let Err(message) = value {
                return Err(self.table.field_error(name, Error::Value(message.clone())));
            }
        }
        self.table
            .validate_fields(true, true, |name| self.values.get(name)?.as_ref().ok())
    }
    fn save(self, db: &Database, scope: Option<&ScopeKey>, upsert: bool) -> Result<R> {
        let table = self.table;
        let mut values = self
            .values
            .into_iter()
            .map(|(name, value)| {
                if !table.columns.contains(&name) {
                    return Err(Error::Schema(format!("unknown input column {name}")));
                }
                Ok((
                    name,
                    value.map_err(|e| table.field_error(name, Error::Value(e)))?,
                ))
            })
            .collect::<Result<BTreeMap<_, _>>>()?;
        if let Some(scope) = scope {
            scope.validate(table)?;
            let name = scope.kind.name();
            let owner = SqlValue::Text(scope.id.to_string());
            if values
                .get(name)
                .is_some_and(|v| *v != SqlValue::Null && v != &owner)
            {
                return Err(Error::Value("cannot insert into a different actor".into()));
            }
            values.insert(name, owner);
        }
        table.validate_fields(true, false, |name| values.get(name))?;
        let target = quote(table.name);
        let fields = table.fields();
        let names = values.keys().map(|name| quote(name)).collect::<Vec<_>>();
        let policy = table.conflict_policy();
        let mut sql = if names.is_empty() {
            format!("INSERT{policy} INTO {target} DEFAULT VALUES")
        } else {
            format!(
                "INSERT{policy} INTO {target} ({}) VALUES ({})",
                names.join(","),
                vec!["?"; names.len()].join(",")
            )
        };
        let upsert = upsert && table.row_id.is_none_or(|name| values.contains_key(name));
        if upsert {
            if table.key.is_empty()
                || table
                    .key
                    .iter()
                    .any(|k| matches!(values.get(k), None | Some(SqlValue::Null)))
            {
                return Err(Error::Value(format!(
                    "upsert requires the complete primary key of {}",
                    table.name
                )));
            }
            let key = table
                .key
                .iter()
                .map(|k| quote(k))
                .collect::<Vec<_>>()
                .join(",");
            sql += &format!(" ON CONFLICT ({key}) DO ");
            let mutable: Vec<_> = values
                .keys()
                .copied()
                .filter(|k| Some(*k) != table.actor && !table.key.contains(k))
                .map(|name| quote(name))
                .collect();
            if mutable.is_empty() {
                sql += "NOTHING";
            } else {
                let assignments = mutable
                    .iter()
                    .map(|c| format!("{c}=excluded.{c}"))
                    .collect::<Vec<_>>();
                let changed = mutable
                    .iter()
                    .map(|c| format!("{c} COLLATE BINARY IS NOT excluded.{c}"))
                    .collect::<Vec<_>>();
                sql += &format!("UPDATE SET {} WHERE ", assignments.join(","));
                if let Some(actor) = table.actor {
                    let names = table.key.iter().copied().filter(|k| *k != actor);
                    for col in names.chain([actor]).map(quote) {
                        sql += &format!("{col} COLLATE BINARY IS excluded.{col} AND ");
                    }
                }
                sql += &format!("({})", changed.join(" OR "));
            }
        }
        sql += &format!(" RETURNING {fields}");
        if let Some(row) = db
            .returning(&sql, params_from_iter(values.values()))?
            .first()
        {
            return R::read(row);
        }
        if !upsert {
            return Err(Error::Value("insert returned no row".into()));
        }
        // A no-op has no RETURNING row. Check ownership again under the write lock.
        let mut keys = table.key.to_vec();
        if let Some(actor) = table.actor.filter(|name| !keys.contains(name)) {
            keys.push(actor);
        }
        let filter = keys
            .iter()
            .map(|&k| {
                let collation = if table.actor.is_some() {
                    " COLLATE BINARY"
                } else {
                    ""
                };
                format!("{}{collation} IS ?", quote(k))
            })
            .collect::<Vec<_>>()
            .join(" AND ");
        let args = keys
            .iter()
            .map(|k| values.get(k).unwrap_or(&SqlValue::Null));
        let query = format!("SELECT {fields} FROM {target} WHERE {filter}");
        let rows = db.sql(&query, params_from_iter(args))?;
        R::read(
            rows.first().ok_or_else(|| {
                Error::Value("the primary key belongs to a different actor or differs under BINARY comparison".into())
            })?,
        )
    }
}

impl<R: Record> Key<R> {
    fn find(&self, db: &Database, scope: Option<&ScopeKey>) -> Result<Option<R>> {
        let table = self.table;
        let mut args = self.values(table)?;
        let mut clauses = table
            .key
            .iter()
            .filter(|&&k| Some(k) != table.actor)
            .map(|name| {
                let op = if table.actor.is_some() { " COLLATE BINARY IS ?" } else { " IS ?" };
                quote(name) + op
            })
            .collect::<Vec<_>>();
        if let Some(scope) = scope {
            scope.validate(table)?;
            clauses.push(format!("{} COLLATE BINARY IS ?", quote(scope.kind.name())));
            args.push(SqlValue::Text(scope.id.to_string()));
        } else if args.len() != table.key.len() {
            return Err(Error::Value(
                "use the matching actor scope for a composite key".into(),
            ));
        }
        let query = format!(
            "SELECT {} FROM {} WHERE {} LIMIT 1",
            table.fields(),
            quote(table.name),
            clauses.join(" AND ")
        );
        db.sql(&query, params_from_iter(args))?
            .first()
            .map(R::read)
            .transpose()
    }
}

impl Database {
    pub fn find<R: Record>(&self, key: Key<R>) -> Result<Option<R>> {
        key.find(self, None)
    }

    pub fn insert_returning<R: Record>(&self, input: Input<R>) -> Result<R> {
        self.with_write(|db| input.save(db, None, false))
    }
    pub fn upsert<R: Record>(&self, input: Input<R>) -> Result<R> {
        self.with_write(|db| input.save(db, None, true))
    }
    pub fn insert_many<R: Record>(
        &self,
        inputs: impl IntoIterator<Item = Input<R>>,
    ) -> Result<Vec<R>> {
        self.with_write(|db| {
            inputs
                .into_iter()
                .map(|i| i.save(db, None, false))
                .collect()
        })
    }
    pub fn upsert_many<R: Record>(
        &self,
        inputs: impl IntoIterator<Item = Input<R>>,
    ) -> Result<Vec<R>> {
        self.with_write(|db| inputs.into_iter().map(|i| i.save(db, None, true)).collect())
    }
}

impl Scope {
    pub fn find<R: Record>(&self, key: Key<R>) -> Result<Option<R>> {
        key.find(self.database(), Some(&self.key))
    }

    pub fn insert_returning<R: Record>(&self, input: Input<R>) -> Result<R> {
        self.database()
            .with_write(|db| input.save(db, Some(&self.key), false))
    }
    pub fn upsert<R: Record>(&self, input: Input<R>) -> Result<R> {
        self.database()
            .with_write(|db| input.save(db, Some(&self.key), true))
    }
    pub fn insert_many<R: Record>(
        &self,
        inputs: impl IntoIterator<Item = Input<R>>,
    ) -> Result<Vec<R>> {
        self.database().with_write(|db| {
            inputs
                .into_iter()
                .map(|i| i.save(db, Some(&self.key), false))
                .collect()
        })
    }
    pub fn upsert_many<R: Record>(
        &self,
        inputs: impl IntoIterator<Item = Input<R>>,
    ) -> Result<Vec<R>> {
        self.database().with_write(|db| {
            inputs
                .into_iter()
                .map(|i| i.save(db, Some(&self.key), true))
                .collect()
        })
    }
}
