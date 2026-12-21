mod family;
use crate::{Id, Query, Record, Result, SqlRow, SqlValue, Subscription, Table};
pub use family::{Family, FamilyQuery, Many};
use rusqlite::params_from_iter;
use std::marker::PhantomData;

#[derive(Clone, Debug, PartialEq)]
pub enum Related<T, I> {
    None,
    /// The target can be on a different page, hidden, or deleted.
    Unavailable(I),
    Loaded(T),
}
#[derive(Clone, Debug, PartialEq)]
pub struct Joined<R, T, I> {
    pub row: R,
    pub related: Related<T, I>,
}

/// Generated descriptor of one local LEFT JOIN in the same actor.
pub struct Reference<R, T, I> {
    sql: &'static str,
    column: usize,
    key: usize,
    source: Table<R>,
    target: Table<T>,
    marker: PhantomData<fn(R) -> I>,
}

impl<R, T, I> Copy for Reference<R, T, I> {}
impl<R, T, I> Clone for Reference<R, T, I> {
    fn clone(&self) -> Self {
        *self
    }
}
impl<R, T, I> Reference<R, T, I> {
    pub const fn new(
        sql: &'static str,
        column: usize,
        key: usize,
        source: Table<R>,
        target: Table<T>,
    ) -> Self {
        Self {
            sql,
            column,
            key,
            source,
            target,
            marker: PhantomData,
        }
    }
}
#[derive(Clone)]
pub struct JoinedQuery<R: Record, T: Record, I: Id> {
    query: Query<R>,
    relation: Reference<R, T, I>,
}
impl<R: Record> Query<R> {
    pub fn include<T: Record, I: Id>(&self, relation: Reference<R, T, I>) -> JoinedQuery<R, T, I> {
        JoinedQuery {
            query: self.clone(),
            relation,
        }
    }
}
impl<R: Record, T: Record, I: Id> Reference<R, T, I> {
    fn read(&self, mut input: SqlRow) -> Result<Joined<R, T, I>> {
        let relation = self;
        let row = R::read(&input)?;
        let width = self.source.columns.len();
        let related = match input.decode::<Option<I>>(relation.column)? {
            None => Related::None,
            Some(id) if input.values.get(width + relation.key) == Some(&SqlValue::Null) => {
                Related::Unavailable(id)
            }
            Some(_) => Related::Loaded(T::read(&SqlRow {
                columns: relation
                    .target
                    .columns
                    .iter()
                    .map(|name| name.to_string())
                    .collect(),
                values: input
                    .values
                    .get_mut(width..)
                    .ok_or_else(|| crate::Error::Schema("invalid join".into()))?
                    .to_vec(),
            })?),
        };
        Ok(Joined { row, related })
    }
}
impl<R: Record, T: Record, I: Id> JoinedQuery<R, T, I> {
    pub fn all(&self) -> Result<Vec<Joined<R, T, I>>> {
        let (sql, args) = self.query.statement(self.relation.sql)?;
        self.query
            .db
            .sql(&sql, params_from_iter(args))?
            .into_iter()
            .map(|row| self.relation.read(row))
            .collect()
    }
    pub fn first(&self) -> Result<Option<Joined<R, T, I>>> {
        let mut query = self.clone();
        query.query.take_first();
        Ok(query.all()?.into_iter().next())
    }
    pub fn watch(&self) -> Subscription<Vec<Joined<R, T, I>>> {
        let query = self.clone();
        self.query.db.watch(move |_| query.all())
    }
    pub fn watch_first(&self) -> Subscription<Option<Joined<R, T, I>>> {
        let query = self.clone();
        self.query.db.watch(move |_| query.first())
    }
}

impl crate::Scope {
    /// Request distinct missing keys. Watch the original query for changes.
    pub async fn load_missing<R: Record, T: Record, I: Id>(
        &self,
        link: Reference<R, T, I>,
        rows: &[Joined<R, T, I>],
    ) -> Result<usize> {
        self.key.validate(link.source)?;
        self.key.validate(link.target)?;
        let index = link
            .source
            .columns
            .iter()
            .position(|&c| c == self.kind().name())
            .ok_or_else(|| crate::Error::Schema("missing actor column".into()))?;
        let mut seen = std::collections::HashSet::new();
        let mut keys = vec![];
        for item in rows {
            if let Related::Unavailable(id) = &item.related {
                if !matches!(item.row.values()?.get(index), Some(SqlValue::Text(owner)) if owner==self.id())
                {
                    return Err(crate::Error::Value(
                        "the reference belongs to another actor".into(),
                    ));
                }
                if seen.insert(id) {
                    keys.push(crate::Key::new(link.target, vec![id.sql_value()]))
                }
            }
        }
        let count = keys.len();
        if count > 0 {
            self.load_keys(link.target, keys).await?;
        }
        Ok(count)
    }
}
