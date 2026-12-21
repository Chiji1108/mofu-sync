use crate::{Error, Result, SqlValue};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(untagged)]
pub enum Element {
    Integer(i64),
    Real(f64),
    Text(String),
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(untagged)]
pub enum Scalar {
    Integer(i64),
    Real(f64),
    Text(String),
    Boolean(bool),
    Null,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Attachment {
    pub id: String,
    pub size: u64,
    #[serde(rename = "type")]
    pub media_type: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub meta: Option<serde_json::Value>,
}

pub trait Record: Sized + Clone + PartialEq + Send + Sync + 'static {
    fn read(row: &SqlRow) -> Result<Self>;
    fn values(&self) -> Result<Vec<SqlValue>>;
}
#[derive(Debug, Clone, PartialEq)]
pub struct SqlRow {
    pub columns: Vec<String>,
    pub values: Vec<SqlValue>,
}
impl SqlRow {
    pub fn get(&self, column: &str) -> Option<&SqlValue> {
        self.columns
            .iter()
            .position(|c| c == column)
            .and_then(|i| self.values.get(i))
    }
    pub fn decode<T: ValueCodec>(&self, i: usize) -> Result<T> {
        T::decode(
            self.values
                .get(i)
                .ok_or_else(|| Error::Value(format!("missing result column {i}")))?,
        )
    }
}

pub trait ValueCodec: Sized + Send + Sync + 'static {
    fn decode(value: &SqlValue) -> Result<Self>;
    fn sql_value(&self) -> Result<SqlValue>;
}

macro_rules! plain {
    ($type:ty,$kind:ident) => {
        impl ValueCodec for $type {
            fn decode(value: &SqlValue) -> Result<Self> {
                if let SqlValue::$kind(v) = value {
                    Ok(v.to_owned())
                } else {
                    Err(Error::Value(concat!("expected ", stringify!($kind)).into()))
                }
            }
            fn sql_value(&self) -> Result<SqlValue> {
                Ok(SqlValue::$kind(self.to_owned()))
            }
        }
    };
}
plain!(String, Text);
plain!(i64, Integer);
plain!(Vec<u8>, Blob);
impl ValueCodec for f64 {
    fn decode(value: &SqlValue) -> Result<Self> {
        match value {
            SqlValue::Integer(n) => Ok(*n as f64),
            SqlValue::Real(x) if x.is_finite() => Ok(*x),
            _ => Err(Error::Value("expected a finite real number".into())),
        }
    }
    fn sql_value(&self) -> Result<SqlValue> {
        if self.is_finite() {
            Ok(SqlValue::Real(*self))
        } else {
            Err(Error::Value("expected a finite number".into()))
        }
    }
}
impl ValueCodec for bool {
    fn decode(value: &SqlValue) -> Result<Self> {
        match value {
            SqlValue::Integer(0) => Ok(false),
            SqlValue::Integer(1) => Ok(true),
            _ => Err(Error::Value("expected 0 or 1".into())),
        }
    }
    fn sql_value(&self) -> Result<SqlValue> {
        Ok(SqlValue::Integer(i64::from(*self)))
    }
}
impl<T: ValueCodec> ValueCodec for Option<T> {
    fn decode(value: &SqlValue) -> Result<Self> {
        if *value == SqlValue::Null {
            Ok(None)
        } else {
            T::decode(value).map(Some)
        }
    }
    fn sql_value(&self) -> Result<SqlValue> {
        self.as_ref()
            .map_or(Ok(SqlValue::Null), ValueCodec::sql_value)
    }
}
macro_rules! json {
    ($type:ty) => {
        impl ValueCodec for $type {
            fn decode(value: &SqlValue) -> Result<Self> {
                Ok(serde_json::from_str(&String::decode(value)?)?)
            }
            fn sql_value(&self) -> Result<SqlValue> {
                Ok(SqlValue::Text(serde_json::to_string(self)?))
            }
        }
    };
}
json!(Vec<Element>);
json!(BTreeMap<String,Scalar>);
json!(Attachment);
