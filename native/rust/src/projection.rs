use crate::query::quote;
use crate::{
    Column, DateOnly, Error, Instant, Order, Query, Record, Result, SqlRow, Subscription, TimeOnly,
    ValueCodec,
};
use rusqlite::params_from_iter;
use std::marker::PhantomData;

/// A built-in expression with a SQLite result type. SUM, AVG, MIN and MAX
/// return None when no non-null input contributed to the aggregate.
pub struct Aggregate<R, T> {
    sql: String,
    marker: PhantomData<fn(R) -> T>,
}

impl<R, T> Aggregate<R, T> {
    fn new(sql: String) -> Self {
        Self {
            sql,
            marker: PhantomData,
        }
    }
    pub fn asc(self) -> Order<R> {
        Order(format!("{} ASC", self.sql), PhantomData)
    }
    pub fn desc(self) -> Order<R> {
        Order(format!("{} DESC", self.sql), PhantomData)
    }
}

pub fn count_rows<R>() -> Aggregate<R, i64> {
    Aggregate::new("COUNT(*)".into())
}

impl<R, T: ValueCodec> Column<R, T> {
    pub fn count(self) -> Aggregate<R, i64> {
        Aggregate::new(format!("COUNT({})", self.sql_name()))
    }
    pub fn count_distinct(self) -> Aggregate<R, i64> {
        Aggregate::new(format!("COUNT(DISTINCT {})", self.sql_name()))
    }
}

// Nullable source columns and nullable aggregates produce a single Option.
macro_rules! numeric {
    ($source:ty, $value:ty) => {
        impl<R> Column<R, $source> {
            pub fn sum(self) -> Aggregate<R, Option<$value>> {
                Aggregate::new(format!("SUM({})", self.sql_name()))
            }
            pub fn avg(self) -> Aggregate<R, Option<f64>> {
                Aggregate::new(format!("AVG({})", self.sql_name()))
            }
        }
    };
}

macro_rules! ordered {
    ($source:ty, $value:ty) => {
        impl<R> Column<R, $source> {
            pub fn min(self) -> Aggregate<R, Option<$value>> {
                Aggregate::new(format!("MIN({})", self.sql_name()))
            }
            pub fn max(self) -> Aggregate<R, Option<$value>> {
                Aggregate::new(format!("MAX({})", self.sql_name()))
            }
        }
    };
}
macro_rules! columns {
    ($methods:ident, $($t:ty),*) => {
        $(
            $methods!($t, $t);
            $methods!(Option<$t>, $t);
        )*
    };
}
columns!(ordered, i64, f64, String, DateOnly, TimeOnly, Instant);
columns!(numeric, i64, f64);

#[derive(Clone)]
pub struct Field {
    sql: String,
    column: Option<&'static str>,
}

pub trait Item<R> {
    type Value: ValueCodec;
    fn field(self) -> Field;
}
impl<R, T: ValueCodec> Item<R> for Column<R, T> {
    type Value = T;
    fn field(self) -> Field {
        Field {
            sql: self.sql_name(),
            column: Some(self.name),
        }
    }
}
impl<R, T: ValueCodec> Item<R> for Aggregate<R, T> {
    type Value = T;
    fn field(self) -> Field {
        Field {
            sql: self.sql,
            column: None,
        }
    }
}

/// Select a single typed value or a tuple from one table.
pub trait Select<R: Record> {
    type Output;
    fn project(self, query: Query<R>) -> Projection<R, Self::Output>;
}

macro_rules! single {
    ($field:ident) => {
        impl<R: Record, T: ValueCodec> Select<R> for $field<R, T> {
            type Output = T;
            fn project(self, query: Query<R>) -> Projection<R, T> {
                Projection {
                    query,
                    fields: vec![self.field()],
                    groups: vec![],
                    decode: |row| row.decode(0),
                }
            }
        }
    };
}
single!(Column);
single!(Aggregate);

macro_rules! tuple {
    ($($i:tt : $t:ident),+) => {
        impl<R: Record, $($t: Item<R>),+> Select<R> for ($($t,)+) {
            type Output = ($($t::Value,)+);
            fn project(self, query: Query<R>) -> Projection<R, Self::Output> {
                Projection {
                    query,
                    fields: vec![$(self.$i.field()),+],
                    groups: vec![],
                    decode: |row| Ok(($(row.decode($i)?,)+)),
                }
            }
        }
    };
}
tuple!(0:A, 1:B);
tuple!(0:A, 1:B, 2:C);
tuple!(0:A, 1:B, 2:C, 3:D);
tuple!(0:A, 1:B, 2:C, 3:D, 4:E);
tuple!(0:A, 1:B, 2:C, 3:D, 4:E, 5:F);

impl<R: Record> Query<R> {
    pub fn select<S: Select<R>>(self, fields: S) -> Projection<R, S::Output> {
        fields.project(self)
    }
}

#[derive(Clone)]
pub struct Projection<R: Record, T> {
    query: Query<R>,
    fields: Vec<Field>,
    groups: Vec<&'static str>,
    decode: fn(&SqlRow) -> Result<T>,
}

impl<R: Record, T> Projection<R, T> {
    pub fn group_by<V>(mut self, column: Column<R, V>) -> Self {
        self.groups.push(column.name);
        self
    }
    pub fn order_by(mut self, order: Order<R>) -> Self {
        self.query = self.query.order_by(order);
        self
    }
    pub fn limit(mut self, n: u32) -> Self {
        self.query = self.query.limit(n);
        self
    }
    pub fn offset(mut self, n: u32) -> Self {
        self.query = self.query.offset(n);
        self
    }
    fn read(&self, query: &Query<R>) -> Result<Vec<T>> {
        if !self.groups.is_empty() || self.fields.iter().any(|f| f.column.is_none()) {
            for name in self.fields.iter().filter_map(|f| f.column) {
                if !self.groups.contains(&name) {
                    return Err(Error::Value(format!(
                        "include {name} in group_by or aggregate it"
                    )));
                }
            }
        }
        let fields = self
            .fields
            .iter()
            .map(|f| f.sql.as_str())
            .collect::<Vec<_>>()
            .join(",");
        let head = format!("SELECT {fields} FROM {}", quote(query.table.name));
        let (sql, args) = query.grouped_statement(&head, &self.groups)?;
        query
            .db
            .sql(&sql, params_from_iter(args))?
            .iter()
            .map(self.decode)
            .collect()
    }
    pub fn all(&self) -> Result<Vec<T>> {
        self.read(&self.query)
    }
    pub fn first(&self) -> Result<Option<T>> {
        let mut first = self.query.clone();
        first.take_first();
        Ok(self.read(&first)?.into_iter().next())
    }
}

impl<R: Record, T: PartialEq + Clone + Send + 'static> Projection<R, T> {
    pub fn watch(&self) -> Subscription<Vec<T>> {
        let projection = self.clone();
        self.query.db.watch(move |_| projection.all())
    }
    pub fn watch_first(&self) -> Subscription<Option<T>> {
        let projection = self.clone();
        self.query.db.watch(move |_| projection.first())
    }
}
