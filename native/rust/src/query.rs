use crate::{Database, Error, Record, Result, SqlValue, Subscription, ValueCodec};
use rusqlite::params_from_iter;
use std::marker::PhantomData;

pub(crate) fn quote(ident: &str) -> String {
    format!("\"{}\"", ident.replace('"', "\"\""))
}

#[derive(Debug)]
pub struct Table<R> {
    pub name: &'static str,
    pub columns: &'static [&'static str],
    pub key: &'static [&'static str],
    pub actor: Option<&'static str>,
    pub(crate) rules: &'static [crate::FieldRule],
    pub(crate) row_id: Option<&'static str>,
    marker: PhantomData<fn() -> R>,
}
impl<R> Clone for Table<R> {
    fn clone(&self) -> Self {
        *self
    }
}
impl<R> Copy for Table<R> {}
impl<R> Table<R> {
    pub const fn new(
        name: &'static str,
        columns: &'static [&'static str],
        key: &'static [&'static str],
        actor: Option<&'static str>,
    ) -> Self {
        Self {
            name,
            columns,
            key,
            actor,
            rules: &[],
            row_id: None,
            marker: PhantomData,
        }
    }
    #[doc(hidden)]
    pub const fn with_row_id(mut self, name: &'static str) -> Self {
        self.row_id = Some(name);
        self
    }
    fn metadata(self) -> String {
        let Some(actor) = self.actor else {
            return "0".into();
        };
        let field = |c: &str| format!("{}.{}", quote(self.name), quote(c));
        let keys = self
            .key
            .iter()
            .filter(|&&k| k != actor)
            .map(|k| field(k))
            .collect::<Vec<_>>()
            .join(",");
        let literal = |s: &str| s.replace(char::from(39), "''");
        format!(
            "actor = '{}/' || {} AND [table] = '{}' AND [key] = json_array({keys})",
            literal(actor),
            field(actor),
            literal(self.name)
        )
    }
    pub fn is_pending(self) -> Filter<R> {
        Filter {
            sql: format!(
                "EXISTS(SELECT 1 FROM mofu_rows WHERE {} AND pending IS NOT NULL)",
                self.metadata()
            ),
            args: vec![],
            marker: PhantomData,
        }
    }
    /// Server insertion order. Unconfirmed inserts come last.
    pub fn by_arrival(self) -> Order<R> {
        Order(
            format!(
                "(SELECT arrival FROM mofu_rows WHERE {}) ASC NULLS LAST",
                self.metadata()
            ),
            PhantomData,
        )
    }
    pub fn newest_first(self) -> Order<R> {
        Order(
            format!(
                "(SELECT arrival FROM mofu_rows WHERE {}) DESC NULLS FIRST",
                self.metadata()
            ),
            PhantomData,
        )
    }
    pub fn arrived_after(self, version: i64) -> Filter<R> {
        Filter {
            sql: format!(
                "(SELECT arrival FROM mofu_rows WHERE {}) > ?",
                self.metadata()
            ),
            args: vec![Ok(SqlValue::Integer(version))],
            marker: PhantomData,
        }
    }
    // Override REPLACE on shared tables, including secondary UNIQUE keys.
    pub(crate) fn conflict_policy(&self) -> &'static str {
        if self.actor.is_some() {
            " OR ABORT"
        } else {
            ""
        }
    }

    pub(crate) fn fields(self) -> String {
        self.columns
            .iter()
            .map(|s| quote(s))
            .collect::<Vec<_>>()
            .join(",")
    }
}

pub struct Column<R, T> {
    pub(crate) name: &'static str,
    marker: PhantomData<fn(R) -> T>,
}
impl<R, T> Copy for Column<R, T> {}
impl<R, T> Clone for Column<R, T> {
    fn clone(&self) -> Self {
        *self
    }
}
impl<R, T: ValueCodec> Column<R, T> {
    pub const fn new(name: &'static str) -> Self {
        Self {
            name,
            marker: PhantomData,
        }
    }
    /// Quoted SQLite identifier, for predicates defined by extensions.
    pub fn sql_name(self) -> String {
        quote(self.name)
    }
    pub fn predicate(self, sql: String, args: Vec<SqlValue>) -> Filter<R> {
        Filter {
            sql,
            args: args.into_iter().map(Ok).collect(),
            marker: PhantomData,
        }
    }
    fn compare(self, op: &str, v: T) -> Filter<R> {
        Filter {
            sql: format!("{} {op} ?", quote(self.name)),
            args: vec![v.sql_value().map_err(|e| e.to_string())],
            marker: PhantomData,
        }
    }
    pub fn eq(self, v: impl Into<T>) -> Filter<R> {
        self.compare("IS", v.into())
    }
    pub fn ne(self, v: impl Into<T>) -> Filter<R> {
        self.compare("IS NOT", v.into())
    }
    pub fn lt(self, v: impl Into<T>) -> Filter<R> {
        self.compare("<", v.into())
    }
    pub fn lte(self, v: impl Into<T>) -> Filter<R> {
        self.compare("<=", v.into())
    }
    pub fn gt(self, v: impl Into<T>) -> Filter<R> {
        self.compare(">", v.into())
    }
    pub fn gte(self, v: impl Into<T>) -> Filter<R> {
        self.compare(">=", v.into())
    }
    pub fn asc(self) -> Order<R> {
        Order(format!("{} ASC", quote(self.name)), PhantomData)
    }
    pub fn desc(self) -> Order<R> {
        Order(format!("{} DESC", quote(self.name)), PhantomData)
    }
    pub fn set(self, v: impl Into<T>) -> Assignment<R> {
        Assignment(self.name, false, v.into().sql_value(), PhantomData)
    }
}
impl<R> Column<R, String> {
    pub fn like(self, v: impl Into<String>) -> Filter<R> {
        self.compare("LIKE", v.into())
    }
}
/// Build an increment assignment, evaluated against the current SQLite row.
impl<R, T: ValueCodec + std::ops::Add<Output = T>> std::ops::Add<T> for Column<R, T> {
    type Output = Assignment<R>;
    fn add(self, v: T) -> Assignment<R> {
        Assignment(self.name, true, v.sql_value(), PhantomData)
    }
}
#[derive(Clone, Debug)]
pub struct Filter<R> {
    sql: String,
    args: Vec<std::result::Result<SqlValue, String>>,
    marker: PhantomData<R>,
}
impl<R> Filter<R> {
    /// Used by generated full-text filters. Never interpolate a user's
    /// string as FTS syntax. Trigrams require at least three scalar values.
    #[doc(hidden)]
    pub fn search(term: &str, sql: &str, short: Option<(&str, usize)>) -> Self {
        let build = |sql: &str, args| Self {
            sql: sql.into(),
            args,
            marker: PhantomData,
        };
        if term.is_empty() || term.contains('\0') {
            return build("0", vec![]);
        }
        if let Some((fallback, count)) = short
            && term.chars().take(3).count() < 3
        {
            return build(fallback, vec![Ok(SqlValue::Text(term.into())); count]);
        }
        let suffix = if short.is_some() { "" } else { "*" };
        let phrase = format!("\"{}\"{suffix}", term.replace('"', "\"\""));
        build(sql, vec![Ok(SqlValue::Text(phrase))])
    }
    fn combine(mut self, op: &str, other: Self) -> Self {
        self.sql = format!("({} {op} {})", self.sql, other.sql);
        self.args.extend(other.args);
        self
    }
    pub fn and(self, other: Self) -> Self {
        self.combine("AND", other)
    }
    pub fn or(self, other: Self) -> Self {
        self.combine("OR", other)
    }
}
impl<R> std::ops::Not for Filter<R> {
    type Output = Self;
    fn not(mut self) -> Self {
        self.sql = format!("NOT ({})", self.sql);
        self
    }
}
pub struct Order<R>(pub(crate) String, pub(crate) PhantomData<R>);
pub struct Assignment<R>(&'static str, bool, Result<SqlValue>, PhantomData<R>);

#[derive(Clone)]
pub struct Query<R: Record> {
    pub(crate) db: Database,
    pub(crate) table: Table<R>,
    pub(crate) scope: Option<crate::scope::ScopeKey>,
    filter: Option<Filter<R>>,
    order: Vec<String>,
    limit: Option<(u32, u32)>,
}

impl Database {
    pub fn from<R: Record>(&self, table: Table<R>) -> Query<R> {
        Query {
            db: self.clone(),
            table,
            scope: None,
            filter: None,
            order: Vec::new(),
            limit: None,
        }
    }
    pub fn insert<R: Record>(&self, table: Table<R>, row: &R) -> Result<()> {
        self.insert_values(table, row.values()?)
    }
    pub(crate) fn insert_values<R: Record>(
        &self,
        table: Table<R>,
        values: Vec<SqlValue>,
    ) -> Result<()> {
        table.validate_row(&values)?;
        let marks = vec!["?"; table.columns.len()].join(",");
        let sql = format!(
            "INSERT{} INTO {} ({}) VALUES ({marks})",
            table.conflict_policy(),
            quote(table.name),
            table.fields()
        );
        self.execute(&sql, params_from_iter(values))?;
        Ok(())
    }
}
impl<R: Record> Query<R> {
    pub fn filter(mut self, f: Filter<R>) -> Self {
        self.filter = Some(match self.filter {
            Some(was) => was.and(f),
            None => f,
        });
        self
    }
    pub fn order_by(mut self, order: Order<R>) -> Self {
        self.order.push(order.0);
        self
    }
    pub fn limit(mut self, n: u32) -> Self {
        self.limit = Some((n, 0));
        self
    }
    pub fn offset(mut self, n: u32) -> Self {
        self.limit = Some((self.limit.map_or(u32::MAX, |x| x.0), n));
        self
    }
    pub(crate) fn window(&self, size: u32, field: Option<&str>, value: SqlValue) -> Result<Self> {
        if size == 0 || size == u32::MAX || self.limit.is_some() {
            return Err(Error::Value(
                "choose a positive page size and remove the separate limit".into(),
            ));
        }
        let mut query = self.clone();
        if let Some(column) = field {
            query = query.filter(Filter {
                sql: format!("{} COLLATE BINARY IS ?", quote(column)),
                args: vec![Ok(value)],
                marker: PhantomData,
            });
        }
        if query.order.is_empty() {
            query = query.order_by(self.table.newest_first());
        }
        query.order.extend(
            self.table
                .key
                .iter()
                .map(|key| format!("{} ASC", quote(key))),
        );
        Ok(query.limit(size + 1))
    }
    fn clause(&self) -> Result<(String, Vec<SqlValue>)> {
        self.statement(&quote(self.table.name))
    }
    // Keep the root order and page independent of the number of joined children.
    pub(crate) fn parent_page(&self, rank: &str) -> Result<(String, Vec<SqlValue>)> {
        let mut page = self.clone();
        page.order.extend(
            self.table
                .key
                .iter()
                .map(|key| format!("{} COLLATE BINARY", quote(key))),
        );
        let head = format!(
            "SELECT row_number() OVER (ORDER BY {}) AS {},{} FROM {}",
            page.order.join(","),
            quote(rank),
            self.table.fields(),
            quote(self.table.name)
        );
        if page.limit.is_none() {
            page.order.clear();
        }
        page.statement(&head)
    }
    pub(crate) fn statement(&self, head: &str) -> Result<(String, Vec<SqlValue>)> {
        self.grouped_statement(head, &[])
    }
    pub(crate) fn grouped_statement(
        &self,
        head: &str,
        groups: &[&str],
    ) -> Result<(String, Vec<SqlValue>)> {
        let mut sql = head.to_string();
        let mut values = Vec::new();
        if let Some(scope) = &self.scope {
            scope.validate(self.table)?;
            sql += &format!(" WHERE {} COLLATE BINARY IS ?", quote(scope.kind.name()));
            values.push(SqlValue::Text(scope.id.to_string()));
        }
        if let Some(f) = &self.filter {
            sql += if self.scope.is_some() {
                " AND ("
            } else {
                " WHERE ("
            };
            sql += &f.sql;
            sql += ")";
            for v in &f.args {
                values.push(v.clone().map_err(Error::Value)?);
            }
        }
        if !groups.is_empty() {
            sql += " GROUP BY ";
            sql += &groups
                .iter()
                .map(|c| quote(c))
                .collect::<Vec<_>>()
                .join(",");
        }
        if !self.order.is_empty() {
            sql += " ORDER BY ";
            sql += &self.order.join(",");
        }
        if let Some((n, offset)) = self.limit {
            sql += &format!(" LIMIT {n} OFFSET {offset}");
        }
        Ok((sql, values))
    }
    fn target(&self) -> Result<(String, Vec<SqlValue>)> {
        if self.filter.is_none() || !self.order.is_empty() || self.limit.is_some() {
            return Err(Error::Value("use a filter without order_by or limit to modify rows. For a whole table, use SQL explicitly".into()));
        }
        self.clause()
    }
    pub fn all(&self) -> Result<Vec<R>> {
        let (tail, args) = self.clause()?;
        self.db
            .sql(
                &format!("SELECT {} FROM {tail}", self.table.fields()),
                params_from_iter(args),
            )?
            .iter()
            .map(R::read)
            .collect()
    }
    pub(crate) fn take_first(&mut self) {
        self.limit = Some((
            self.limit.map_or(1, |x| x.0.min(1)),
            self.limit.map_or(0, |x| x.1),
        ));
    }
    pub fn first(&self) -> Result<Option<R>> {
        let mut q = self.clone();
        q.take_first();
        Ok(q.all()?.into_iter().next())
    }
    pub fn count(&self) -> Result<i64> {
        let (tail, args) = self.clause()?;
        self.db.sql(
            &format!("SELECT count(*) FROM (SELECT 1 FROM {tail})"),
            params_from_iter(args),
        )?[0]
            .decode(0)
    }
    fn changes(
        &self,
        edits: impl IntoIterator<Item = Assignment<R>>,
    ) -> Result<(String, Vec<SqlValue>)> {
        let (tail, args) = self.target()?;
        let mut columns = Vec::new();
        let mut seen = std::collections::HashSet::new();
        let mut values = Vec::new();
        let mut changed = Vec::new();
        let mut fields = std::collections::BTreeMap::new();
        for Assignment(name, increment, v, _) in edits {
            if self
                .scope
                .as_ref()
                .is_some_and(|scope| scope.kind.name() == name)
            {
                return Err(Error::Value("cannot change actor in an actor scope".into()));
            }
            if !seen.insert(name) {
                return Err(Error::Value("assign each column only once".into()));
            }
            let col = quote(name);
            let value = if increment {
                format!("{col} + ?")
            } else {
                "?".into()
            };
            columns.push(format!("{col} = {value}"));
            changed.push(format!("{col} COLLATE BINARY IS NOT ({value})"));
            if !increment {
                fields.insert(name, values.len());
            }
            values.push(v.map_err(|e| self.table.field_error(name, e))?);
        }
        if columns.is_empty() {
            return Err(Error::Value("update needs a column".into()));
        }
        self.table
            .validate_fields(false, false, |name| fields.get(name).map(|&i| &values[i]))?;
        let mut bound = values.clone();
        bound.extend(args);
        bound.extend(values);
        let q = quote(self.table.name);
        let sql = format!(
            "UPDATE{} {q} SET {}{} AND ({})",
            self.table.conflict_policy(),
            columns.join(","),
            &tail[q.len()..],
            changed.join(" OR ")
        );
        Ok((sql, bound))
    }
    pub fn update(&self, edits: impl IntoIterator<Item = Assignment<R>>) -> Result<usize> {
        let (sql, values) = self.changes(edits)?;
        self.db
            .execute(&sql, params_from_iter(values))
            .map_err(|e| self.table.check_error(e))
    }
    pub fn update_returning(
        &self,
        edits: impl IntoIterator<Item = Assignment<R>>,
    ) -> Result<Vec<R>> {
        let (sql, args) = self.changes(edits)?;
        self.returned(sql, args)
            .map_err(|e| self.table.check_error(e))
    }
    pub fn delete_returning(&self) -> Result<Vec<R>> {
        let (tail, args) = self.target()?;
        self.returned(format!("DELETE FROM {tail}"), args)
    }
    fn returned(&self, sql: String, args: Vec<SqlValue>) -> Result<Vec<R>> {
        self.db.with_write(|db| {
            db.returning(
                &format!("{sql} RETURNING {}", self.table.fields()),
                params_from_iter(args),
            )?
            .iter()
            .map(R::read)
            .collect()
        })
    }
    pub fn delete(&self) -> Result<usize> {
        let (tail, args) = self.target()?;
        self.db
            .execute(&format!("DELETE FROM {tail}"), params_from_iter(args))
    }
    pub fn watch(&self) -> Subscription<Vec<R>> {
        let query = self.clone();
        self.db.watch(move |_| query.all())
    }
    pub fn watch_first(&self) -> Subscription<Option<R>> {
        let query = self.clone();
        self.db.watch(move |_| query.first())
    }
    pub fn watch_count(&self) -> Subscription<i64> {
        let query = self.clone();
        self.db.watch(move |_| query.count())
    }
}
