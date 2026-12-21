use crate::{Database, Error, Result, Scope, SqlRow, SqlValue, Subscription};
use rusqlite::params_from_iter;

/// A generated SELECT with all parameter values bound. The same statement
/// can be fetched once or repeatedly inside a tracked SQLite snapshot.
#[derive(Clone)]
pub struct SqlQuery<R> {
    db: Database,
    sql: &'static str,
    args: std::result::Result<Vec<SqlValue>, String>,
    tables: &'static [&'static str],
    decode: fn(&SqlRow) -> Result<R>,
}

impl<R: PartialEq + Clone + Send + 'static> SqlQuery<R> {
    pub fn new(
        db: &Database,
        sql: &'static str,
        args: Result<Vec<SqlValue>>,
        tables: &'static [&'static str],
        decode: fn(&SqlRow) -> Result<R>,
    ) -> Self {
        Self {
            db: db.clone(),
            sql,
            args: args.map_err(|e| e.to_string()),
            tables,
            decode,
        }
    }

    pub fn scoped(
        scope: &Scope,
        actor: &str,
        bindings: usize,
        sql: &'static str,
        args: Result<Vec<SqlValue>>,
        tables: &'static [&'static str],
        decode: fn(&SqlRow) -> Result<R>,
    ) -> Self {
        let args = args.and_then(|args| {
            if scope.kind().name() != actor {
                return Err(Error::Schema(format!("expected a {actor} scope")));
            }
            let mut all = vec![SqlValue::Text(scope.id().to_owned()); bindings];
            all.extend(args);
            Ok(all)
        });
        Self::new(scope.database(), sql, args, tables, decode)
    }

    pub fn all(&self) -> Result<Vec<R>> {
        let args = self
            .args
            .as_ref()
            .map_err(|message| Error::Value(message.clone()))?;
        self.db.depend_on(self.tables);
        self.db
            .sql(self.sql, params_from_iter(args))?
            .iter()
            .map(self.decode)
            .collect()
    }

    pub fn watch(&self) -> Subscription<Vec<R>> {
        let query = self.clone();
        self.db.watch(move |_| query.all())
    }
}

impl Scope {
    /// Used by generated SQL mutations to bind the owner after any SET values.
    #[doc(hidden)]
    pub fn bind_sql_actor(
        &self,
        actor: &str,
        index: usize,
        mut args: Vec<SqlValue>,
    ) -> Result<Vec<SqlValue>> {
        if self.kind().name() != actor || index > args.len() {
            return Err(Error::Schema(format!("expected a {actor} scope")));
        }
        args.insert(index, SqlValue::Text(self.id().to_owned()));
        Ok(args)
    }
}

impl Database {
    /// Keep RETURNING decoding inside the transaction. Reuse an existing
    /// write transaction when executing several generated statements.
    pub fn returning_as<R>(
        &self,
        sql: &str,
        args: Vec<SqlValue>,
        decode: fn(&SqlRow) -> Result<R>,
    ) -> Result<Vec<R>> {
        self.with_write(|db| {
            db.returning(sql, params_from_iter(args))?
                .iter()
                .map(decode)
                .collect()
        })
    }
}

/// Bind a checked IN list with a single parameter, including an empty list.
#[doc(hidden)]
pub fn sql_list<T: crate::ValueCodec>(values: &[T]) -> Result<SqlValue> {
    let mut items = Vec::with_capacity(values.len());
    for value in values {
        let item = match value.sql_value()? {
            SqlValue::Integer(n) => serde_json::Value::from(n),
            SqlValue::Real(n) if n.is_finite() => serde_json::Value::from(n),
            SqlValue::Text(s) if !s.contains('\0') => serde_json::Value::String(s),
            _ => {
                return Err(Error::Value(
                    "expected a number or text without NUL in an IN list".into(),
                ));
            }
        };
        items.push(item);
    }
    Ok(SqlValue::Text(serde_json::to_string(&items)?))
}
