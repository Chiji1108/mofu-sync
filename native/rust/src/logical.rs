use crate::{Error, Result, SqlValue, ValueCodec};
use std::{fmt, str::FromStr};

fn invalid() -> Error {
    Error::Value("invalid date or time".into())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct DateOnly([u16; 3]);

impl DateOnly {
    pub fn new(year: u16, month: u16, day: u16) -> Result<Self> {
        let leap =
            year.is_multiple_of(4) && (!year.is_multiple_of(100) || year.is_multiple_of(400));
        let lengths = [
            31,
            if leap { 29 } else { 28 },
            31,
            30,
            31,
            30,
            31,
            31,
            30,
            31,
            30,
            31,
        ];
        if !(1..=9999).contains(&year)
            || !(1..=12).contains(&month)
            || !(1..=lengths[usize::from(month) - 1]).contains(&day)
        {
            return Err(invalid());
        }
        Ok(Self([year, month, day]))
    }
    pub fn components(self) -> [u16; 3] {
        self.0
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct TimeOnly([u16; 3]);

impl TimeOnly {
    pub fn new(hour: u16, minute: u16, second: u16) -> Result<Self> {
        if hour > 23 || minute > 59 || second > 59 {
            return Err(invalid());
        }
        Ok(Self([hour, minute, second]))
    }
    pub fn components(self) -> [u16; 3] {
        self.0
    }
}

macro_rules! temporal {
    ($name:ident, $separator:literal, $template:literal) => {
        impl fmt::Display for $name {
            fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                let [a, b, c] = self.0;
                write!(f, $template, a, b, c)
            }
        }
        impl FromStr for $name {
            type Err = Error;
            fn from_str(value: &str) -> Result<Self> {
                let mut parts = value.split($separator);
                let mut next = || {
                    parts
                        .next()
                        .and_then(|s| s.parse().ok())
                        .ok_or_else(invalid)
                };
                let result = Self::new(next()?, next()?, next()?)?;
                if value != result.to_string() {
                    return Err(invalid());
                }
                Ok(result)
            }
        }
        impl ValueCodec for $name {
            fn decode(value: &SqlValue) -> Result<Self> {
                String::decode(value)?.parse()
            }
            fn sql_value(&self) -> Result<SqlValue> {
                Ok(SqlValue::Text(self.to_string()))
            }
        }
    };
}
temporal!(DateOnly, '-', "{:04}-{:02}-{:02}");
temporal!(TimeOnly, ':', "{:02}:{:02}:{:02}");

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Instant(i64);
impl Instant {
    pub fn from_millis(ms: i64) -> Result<Self> {
        if !(-62_135_596_800_000..=253_402_300_799_999).contains(&ms) {
            return Err(invalid());
        }
        Ok(Self(ms))
    }
    pub fn as_millis(self) -> i64 {
        self.0
    }
}
impl ValueCodec for Instant {
    fn decode(value: &SqlValue) -> Result<Self> {
        Self::from_millis(i64::decode(value)?)
    }
    fn sql_value(&self) -> Result<SqlValue> {
        Ok(SqlValue::Integer(self.0))
    }
}

/// Implemented by generated nominal ids. Unknown and missing references
/// retain the same identity type as rows fetched from their target table.
pub trait Id: ValueCodec + Clone + Eq + std::hash::Hash {
    fn as_str(&self) -> &str;
}

/// A fresh, locally-generated UUID for generated id types.
pub fn new_id() -> String {
    uuid::Uuid::new_v4().to_string()
}
