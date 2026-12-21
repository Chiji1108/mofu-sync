use crate::{Error, HeldRange, Query, Record, Result, SqlValue, Subscription, sync::key_value};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Coverage {
    NotLoaded,
    Partial,
    Complete,
}

/// Local window and held ranges, as of the last successful exchange.
#[derive(Debug, Clone, PartialEq)]
pub struct Page<R> {
    pub rows: Vec<R>,
    pub has_more_local: bool,
    pub ranges: Vec<HeldRange>,
}
impl<R> Page<R> {
    pub fn coverage(&self) -> Coverage {
        match self.ranges.as_slice() {
            [] => Coverage::NotLoaded,
            [
                HeldRange {
                    after: 0,
                    through: None,
                },
            ] => Coverage::Complete,
            _ => Coverage::Partial,
        }
    }
}

impl<R: Record> Query<R> {
    pub fn page(&self, size: u32, partition: impl Into<SqlValue>) -> Result<Page<R>> {
        let scope = self
            .scope
            .as_ref()
            .ok_or_else(|| Error::Value("use an actor scope for a page".into()))?;
        scope.validate(self.table)?;
        let projection = self.db.projection(scope.kind)?;
        let spec = projection
            .tables
            .get(self.table.name)
            .ok_or_else(|| Error::Schema("unknown page table".into()))?;
        let field = spec["partitionBy"].as_str();
        let value = partition.into();
        if (field.is_none() && spec["paged"] != true)
            || field.is_none() != (value == SqlValue::Null)
        {
            return Err(Error::Value(format!(
                "check the partition key for {}",
                self.table.name
            )));
        }
        let part = key_value(value.clone())?;
        let query = self.window(size, field, value)?;
        let name = format!("{}/{}", scope.kind.name(), scope.id);
        self.db.fetch(|db| {
            let mut rows = query.all()?;
            let has_more_local = rows.len() > size as usize;
            rows.truncate(size as usize);
            let ranges = db.ranges(&name, self.table.name, &part)?;
            Ok(Page {
                rows,
                has_more_local,
                ranges,
            })
        })
    }
    pub fn watch_page(&self, size: u32, partition: impl Into<SqlValue>) -> Subscription<Page<R>> {
        let value = partition.into();
        let query = self.clone();
        self.db.watch(move |_| query.page(size, value.clone()))
    }
}
