//! The event and position format used by the sequence extensions.
#![forbid(unsafe_code)]
use mofu_sync::{Error, Result, SqlValue, ValueCodec};
use std::collections::{BTreeMap, HashMap};

pub fn check(ok: bool) -> Result<()> {
    if !ok {
        return Err(Error::Value(
            "invalid collaboration operation or selection".into(),
        ));
    }
    Ok(())
}

#[derive(Clone, Debug, PartialEq, Eq, Default)]
pub struct Log(BTreeMap<String, String>);
impl Log {
    pub fn decode(value: &SqlValue) -> Result<Self> {
        Ok(Self(serde_json::from_str(&String::decode(value)?)?))
    }
    pub fn value(&self) -> Result<SqlValue> {
        Ok(SqlValue::Text(serde_json::to_string(&self.0)?))
    }
    pub fn each(&self, mut apply: impl FnMut(&str, &[String]) -> Result<()>) -> Result<()> {
        let mut clock = 0u64;
        for (id, raw) in &self.0 {
            check(
                id.len() == 40
                    && id
                        .bytes()
                        .all(|b| b.is_ascii_digit() || matches!(b, b'a'..=b'f')),
            )?;
            let t = u64::from_str_radix(&id[..8], 16).unwrap_or(0);
            check(t > 0 && t <= clock + 1)?;
            clock = t;
            let op: Vec<String> = serde_json::from_str(raw)?;
            check(!op.is_empty())?;
            apply(id, &op)?;
        }
        Ok(())
    }
    pub fn append(&self, op: &[&str]) -> Result<Self> {
        let last = self
            .0
            .last_key_value()
            .and_then(|(key, _)| key.get(..8))
            .and_then(|s| u64::from_str_radix(s, 16).ok())
            .unwrap_or(0);
        let id = format!("{:08x}{}", last + 1, uuid::Uuid::new_v4().simple());
        let mut next = self.clone();
        next.0.insert(id, serde_json::to_string(op)?);
        Ok(next)
    }
    pub fn merge(&self, other: &Self) -> Result<Self> {
        let mut result = self.clone();
        for (id, value) in &other.0 {
            if let Some(previous) = result.0.insert(id.clone(), value.clone()) {
                check(previous == *value)?;
            }
        }
        Ok(result)
    }
}

pub struct Sequence<T> {
    pub entries: HashMap<String, T>,
    children: HashMap<String, Vec<String>>,
}
impl<T> Default for Sequence<T> {
    fn default() -> Self {
        Self {
            entries: HashMap::new(),
            children: HashMap::new(),
        }
    }
}
impl<T> Sequence<T> {
    pub fn insert(&mut self, id: &str, after: &str, value: T) -> Result<()> {
        check(after.is_empty() || self.entries.contains_key(after))?;
        self.entries.insert(id.into(), value);
        self.children
            .entry(after.into())
            .or_default()
            .push(id.into());
        Ok(())
    }
    /// Visit the newest sibling first. An explicit stack keeps large runs
    /// and long chains of moves off the thread stack.
    pub fn walk(mut self, mut visit: impl FnMut(&str, T)) {
        let mut stack = self.children.remove("").unwrap_or_default();
        while let Some(id) = stack.pop() {
            if let Some(value) = self.entries.remove(&id) {
                visit(&id, value)
            }
            if let Some(children) = self.children.remove(&id) {
                stack.extend(children)
            }
        }
    }
}
