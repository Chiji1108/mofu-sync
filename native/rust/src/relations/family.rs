use super::{Joined, Reference};
use crate::{
    Error, Id, Query, Record, Result, SqlRow, SqlValue, Subscription, Table, query::quote,
};
use rusqlite::params_from_iter;
use std::sync::Arc;

/// A parent and all matching children stored in this replica.
#[derive(Clone, Debug, PartialEq)]
pub struct Family<P, C> {
    pub row: P,
    pub children: Vec<C>,
}

#[derive(Clone)]
struct Edge {
    from: &'static str,
    table: &'static str,
    columns: &'static [&'static str],
    keys: &'static [&'static str],
    actor: Option<&'static str>,
    left: usize,
    right: usize,
}

impl Edge {
    fn new<R, T>(from: Table<R>, to: Table<T>, left: usize, right: usize) -> Self {
        Self {
            from: from.name,
            table: to.name,
            columns: to.columns,
            keys: to.key,
            actor: to.actor,
            left,
            right,
        }
    }
}

type Read<C> = dyn Fn(&[SqlRow], usize) -> Result<Vec<C>> + Send + Sync;

/// A typed path starting at a reference to P. Construct with
/// `Reference::including` or `Reference::including_many`.
#[derive(Clone)]
pub struct Many<P, C> {
    parent: Table<P>,
    steps: Vec<Edge>,
    read: Arc<Read<C>>,
}

fn part(row: &SqlRow, offset: usize, columns: &[&str]) -> Result<SqlRow> {
    let values = row
        .values
        .get(offset..offset + columns.len())
        .ok_or_else(|| Error::Schema("mismatched relation columns".into()))?;
    Ok(SqlRow {
        columns: columns.iter().map(|s| s.to_string()).collect(),
        values: values.to_vec(),
    })
}

impl<R: Record, P: Record, I: Id> Reference<R, P, I> {
    fn children<C>(
        &self,
        extra: &[Edge],
        read: impl Fn(&[SqlRow], usize) -> Result<Vec<C>> + Send + Sync + 'static,
    ) -> Many<P, C> {
        let column = self.column;
        let mut steps = vec![Edge::new(self.target, self.source, self.key, column)];
        steps.extend_from_slice(extra);
        Many {
            parent: self.target,
            steps,
            read: Arc::new(move |rows, offset| {
                if rows[0].values[offset + column] == SqlValue::Null {
                    return Ok(Vec::new());
                }
                read(rows, offset)
            }),
        }
    }

    /// Include each child's related row together with the link itself.
    pub fn including<T: Record, K: Id>(self, link: Reference<R, T, K>) -> Many<P, Joined<R, T, K>> {
        let step = Edge::new(link.source, link.target, link.column, link.key);
        let fields = [self.source.columns, link.target.columns].concat();
        self.children(&[step], move |rows, offset| {
            rows.iter()
                .map(|row| link.read(part(row, offset, &fields)?))
                .collect()
        })
    }

    pub fn including_many<C: 'static>(self, next: impl Into<Many<R, C>>) -> Many<P, Family<R, C>> {
        let path = next.into();
        let key = path.steps[0].left;
        let steps = path.steps.clone();
        self.children(&steps, move |rows, offset| {
            path.group(rows, offset, offset + key)
        })
    }
}

impl<R: Record, P: Record, I: Id> From<Reference<R, P, I>> for Many<P, R> {
    fn from(link: Reference<R, P, I>) -> Self {
        link.children(&[], move |rows, offset| {
            rows.iter()
                .map(|row| R::read(&part(row, offset, link.source.columns)?))
                .collect()
        })
    }
}

impl<P: Record, C> Many<P, C> {
    fn group(&self, mut rows: &[SqlRow], offset: usize, key: usize) -> Result<Vec<Family<P, C>>> {
        let mut results = Vec::new();
        while let Some(first) = rows.first() {
            let n = rows
                .iter()
                .take_while(|r| r.values[key] == first.values[key])
                .count();
            let row = P::read(&part(first, offset, self.parent.columns)?)?;
            let children = (self.read)(&rows[..n], offset + self.parent.columns.len())?;
            results.push(Family { row, children });
            rows = &rows[n..];
        }
        Ok(results)
    }
}

#[derive(Clone)]
pub struct FamilyQuery<P: Record, C> {
    query: Query<P>,
    path: Many<P, C>,
}

impl<P: Record> Query<P> {
    pub fn include_many<C>(&self, path: impl Into<Many<P, C>>) -> FamilyQuery<P, C> {
        FamilyQuery {
            query: self.clone(),
            path: path.into(),
        }
    }
}

impl<P: Record, C: Clone + PartialEq + Send + Sync + 'static> FamilyQuery<P, C> {
    pub fn all(&self) -> Result<Vec<Family<P, C>>> {
        let table = self.query.table;
        let mut rank = "_mofu_rank".to_string();
        while table.columns.iter().any(|c| c.eq_ignore_ascii_case(&rank)) {
            rank.push('_');
        }
        let (page, args) = self.query.parent_page(&rank)?;
        let mut fields = vec!["p0.*".to_string()];
        let mut joins = String::new();
        let mut order = vec![format!("p0.{rank}")];
        let mut previous = table.name;
        let mut columns = table.columns;
        for (n, edge) in self.path.steps.iter().enumerate() {
            if previous != edge.from
                || edge.actor != table.actor
                || edge.left >= columns.len()
                || edge.right >= edge.columns.len()
            {
                return Err(Error::Schema(format!(
                    "incompatible relation to {}",
                    edge.table
                )));
            }
            let a = format!("p{n}");
            let b = format!("p{}", n + 1);
            joins += &format!(
                " LEFT JOIN {} AS {b} ON {b}.{} COLLATE BINARY = {a}.{}",
                quote(edge.table),
                quote(edge.columns[edge.right]),
                quote(columns[edge.left])
            );
            if let Some(actor) = edge.actor {
                let actor = quote(actor);
                joins += &format!(" AND {b}.{actor} COLLATE BINARY IS {a}.{actor}");
            }
            fields.extend(edge.columns.iter().map(|s| format!("{b}.{}", quote(s))));
            order.extend(
                edge.keys
                    .iter()
                    .map(|s| format!("{b}.{} COLLATE BINARY", quote(s))),
            );
            previous = edge.table;
            columns = edge.columns;
        }
        let sql = format!(
            "SELECT {} FROM ({page}) AS p0{joins} ORDER BY {}",
            fields.join(","),
            order.join(",")
        );
        let rows = self.query.db.sql(&sql, params_from_iter(args))?;
        self.path.group(&rows, 1, 0)
    }

    pub fn first(&self) -> Result<Option<Family<P, C>>> {
        let mut query = self.clone();
        query.query.take_first();
        Ok(query.all()?.into_iter().next())
    }

    pub fn watch(&self) -> Subscription<Vec<Family<P, C>>> {
        let query = self.clone();
        self.query.db.watch(move |_| query.all())
    }

    pub fn watch_first(&self) -> Subscription<Option<Family<P, C>>> {
        let query = self.clone();
        self.query.db.watch(move |_| query.first())
    }
}
