use crate::{Error, Record, Result, SqlValue, Table};
use std::fmt;

#[derive(Debug, Clone, Copy)]
pub struct FieldRule {
    pub name: &'static str,
    pub required: bool,
    pub nullable: bool,
    pub limits: &'static [(&'static str, f64)],
}

#[derive(Debug, Clone, PartialEq)]
pub struct ValidationIssue {
    pub table: &'static str,
    pub field: &'static str,
    pub code: &'static str,
    pub limit: Option<f64>,
}

#[derive(Debug, thiserror::Error)]
pub struct ValidationError {
    pub issues: Vec<ValidationIssue>,
}

impl fmt::Display for ValidationError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        for (i, issue) in self.issues.iter().enumerate() {
            if i > 0 {
                writeln!(f)?;
            }
            write!(f, "{}.{} violates {}", issue.table, issue.field, issue.code)?;
        }
        Ok(())
    }
}

impl FieldRule {
    fn problem(self, value: Option<&SqlValue>, inserting: bool) -> Option<&'static str> {
        let Some(value) = value else {
            return (inserting && self.required).then_some("required");
        };
        let n = match value {
            SqlValue::Null => return (!self.nullable).then_some("null"),
            SqlValue::Integer(n) => {
                if !(-9_007_199_254_740_991..=9_007_199_254_740_991).contains(n) {
                    return Some("type");
                }
                *n as f64
            }
            SqlValue::Real(n) if n.is_finite() => *n,
            SqlValue::Real(_) => return Some("type"),
            SqlValue::Text(s) if !self.limits.is_empty() => {
                if s.contains('\0') {
                    return Some("unicode");
                }
                s.chars().count() as f64
            }
            _ => return None,
        };
        self.limits.iter().find_map(|&(code, bound)| {
            let invalid = match code {
                "minLength" | "minimum" => n < bound,
                "maxLength" | "maximum" => n > bound,
                "exclusiveMinimum" => n <= bound,
                "exclusiveMaximum" => n >= bound,
                _ => true,
            };
            invalid.then_some(code)
        })
    }

    fn issue(self, table: &'static str, code: &'static str) -> ValidationIssue {
        ValidationIssue {
            table,
            field: self.name,
            code,
            limit: self
                .limits
                .iter()
                .find(|(key, _)| *key == code)
                .map(|(_, n)| *n),
        }
    }
}

impl<R> Table<R> {
    #[must_use]
    pub const fn with_rules(mut self, rules: &'static [FieldRule]) -> Self {
        self.rules = rules;
        self
    }

    pub fn field_error(self, name: &'static str, error: Error) -> Error {
        if let Some(rule) = self
            .rules
            .iter()
            .find(|r| r.name == name && !r.limits.is_empty())
        {
            return ValidationError {
                issues: vec![rule.issue(self.name, "type")],
            }
            .into();
        }
        error
    }

    /// Validate a complete typed record without opening a database.
    pub fn validate(self, row: &R) -> Result<()>
    where
        R: Record,
    {
        self.validate_row(&row.values()?)
    }

    pub(crate) fn validate_row(self, values: &[SqlValue]) -> Result<()> {
        if values.len() != self.columns.len() {
            return Err(Error::Schema(format!(
                "wrong number of values for {}",
                self.name
            )));
        }
        self.validate_fields(true, false, |name| {
            self.columns
                .iter()
                .position(|&c| c == name)
                .map(|i| &values[i])
        })
    }

    pub(crate) fn validate_fields<'a>(
        self,
        inserting: bool,
        implicit_actor: bool,
        get: impl Fn(&'static str) -> Option<&'a SqlValue>,
    ) -> Result<()> {
        let issues: Vec<_> = self
            .rules
            .iter()
            .filter_map(|rule| {
                let value = get(rule.name);
                if implicit_actor && self.actor == Some(rule.name) && value.is_none() {
                    return None;
                }
                rule.problem(value, inserting)
                    .map(|code| rule.issue(self.name, code))
            })
            .collect();
        if issues.is_empty() {
            Ok(())
        } else {
            Err(ValidationError { issues }.into())
        }
    }

    pub(crate) fn check_error(self, error: Error) -> Error {
        if let Error::Sqlite(rusqlite::Error::SqliteFailure(_, Some(message))) = &error {
            for rule in self.rules.iter().filter(|r| !r.limits.is_empty()) {
                for code in rule
                    .limits
                    .iter()
                    .map(|pair| pair.0)
                    .chain(["type", "unicode"])
                {
                    if message.ends_with(&format!("mofu:{code}:{}.{}", self.name, rule.name)) {
                        return ValidationError {
                            issues: vec![rule.issue(self.name, code)],
                        }
                        .into();
                    }
                }
            }
        }
        error
    }
}
