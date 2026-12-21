//! A sequence of strings with stable ids, explicit moves and delete wins.
#![forbid(unsafe_code)]
use mofu_operations::{Log, Sequence, check};
use mofu_sync::{Error, Result, SqlValue, ValueCodec};
use std::collections::{HashMap, HashSet};

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Item {
    pub id: String,
    pub value: String,
    position: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct OrderedList {
    log: Log,
    items: Vec<Item>,
}
impl OrderedList {
    fn read(log: Log) -> Result<Self> {
        let mut order = Sequence::default();
        let mut visible: HashMap<String, Item> = HashMap::new();
        let mut deleted = HashSet::new();
        log.each(|id, op| {
            check(op.len() >= 2)?;
            let target = &op[1];
            if op[0] == "i" {
                check(op.len() == 3)?;
                order.insert(id, target, id.to_owned())?;
                visible.insert(
                    id.into(),
                    Item {
                        id: id.into(),
                        value: op[2].clone(),
                        position: id.into(),
                    },
                );
            } else {
                let item = visible
                    .get_mut(target)
                    .ok_or_else(|| Error::Value("unknown list item".into()))?;
                match op[0].as_str() {
                    "m" if op.len() == 3 && order.entries.get(&op[2]) != Some(target) => {
                        order.insert(id, &op[2], target.clone())?;
                        item.position = id.into();
                    }
                    "v" if op.len() == 3 => item.value = op[2].clone(),
                    "d" if op.len() == 2 => {
                        deleted.insert(target.clone());
                    }
                    _ => check(false)?,
                }
            }
            Ok(())
        })?;
        let mut items = Vec::new();
        order.walk(|position, id| {
            if visible
                .get(&id)
                .is_some_and(|item| item.position == position)
                && !deleted.contains(&id)
                && let Some(item) = visible.remove(&id)
            {
                items.push(item)
            }
        });
        Ok(Self { log, items })
    }
    pub fn items(&self) -> &[Item] {
        &self.items
    }
    pub fn values(&self) -> Vec<&str> {
        self.items.iter().map(|i| i.value.as_str()).collect()
    }
    pub fn insert(&self, at: usize, value: &str) -> Result<Self> {
        check(at <= self.items.len())?;
        let parent = if at == 0 {
            ""
        } else {
            &self.items[at - 1].position
        };
        Self::read(self.log.append(&["i", parent, value])?)
    }
    pub fn append(&self, value: &str) -> Result<Self> {
        self.insert(self.items.len(), value)
    }
    pub fn move_to(&self, id: &str, to: usize) -> Result<Self> {
        let others = self
            .items
            .iter()
            .filter(|item| item.id != id)
            .collect::<Vec<_>>();
        check(others.len() < self.items.len() && to <= others.len())?;
        let parent = if to == 0 {
            ""
        } else {
            &others[to - 1].position
        };
        Self::read(self.log.append(&["m", id, parent])?)
    }
    pub fn set(&self, id: &str, value: &str) -> Result<Self> {
        check(self.items.iter().any(|item| item.id == id))?;
        Self::read(self.log.append(&["v", id, value])?)
    }
    pub fn remove(&self, id: &str) -> Result<Self> {
        check(self.items.iter().any(|item| item.id == id))?;
        Self::read(self.log.append(&["d", id])?)
    }
    pub fn merge(&self, other: &Self) -> Result<Self> {
        Self::read(self.log.merge(&other.log)?)
    }
}
impl ValueCodec for OrderedList {
    fn decode(value: &SqlValue) -> Result<Self> {
        Self::read(Log::decode(value)?)
    }
    fn sql_value(&self) -> Result<SqlValue> {
        self.log.value()
    }
}
