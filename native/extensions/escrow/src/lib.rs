//! A bounded counter issued by the actor. Only the local installation's
//! allocation is available to spend offline. Reuse request ids on retry.
#![forbid(unsafe_code)]
use mofu_sync::{Error, Result, SqlValue, ValueCodec};
use std::collections::BTreeMap;

fn invalid() -> Error {
    Error::Value("invalid escrow ledger or request".into())
}
fn check(condition: bool) -> Result<()> {
    if condition { Ok(()) } else { Err(invalid()) }
}
fn safe(n: i64) -> Result<i64> {
    check((0..=9_007_199_254_740_991).contains(&n))?;
    Ok(n)
}
fn id(key: &str) -> Result<()> {
    check(
        (1..=96).contains(&key.len())
            && key
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-'),
    )
}
fn decimal(s: &str) -> Result<i64> {
    let n: i64 = s.parse().map_err(|_| invalid())?;
    check(n.to_string() == s)?;
    safe(n)
}
type Ledger = BTreeMap<String, String>;
#[derive(Debug, Clone, PartialEq, Eq, Default)]
struct Rights {
    granted: i64,
    used: i64,
}
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Escrow {
    ledger: Ledger,
    capacity: i64,
    remaining: i64,
    unallocated: i64,
    accounts: BTreeMap<String, Rights>,
}
impl Escrow {
    fn read(ledger: Ledger) -> Result<Self> {
        let capacity = decimal(ledger.get("capacity").ok_or_else(invalid)?)?;
        let mut accounts = BTreeMap::<String, Rights>::new();
        let mut intervals = BTreeMap::<String, Vec<(i64, i64)>>::new();
        let (mut allocated, mut spent, mut returned, mut restocked) = (0, 0, 0, 0);
        for (key, value) in &ledger {
            if key == "capacity" {
                continue;
            }
            id(key.strip_prefix("op:").ok_or_else(invalid)?)?;
            let [kind, device, cursor, n]: [String; 4] = serde_json::from_str(value)?;
            let offset = decimal(&cursor)?;
            let units = decimal(&n)?;
            check(units > 0)?;
            if kind == "refill" {
                check(device.is_empty() && offset == 0)?;
                restocked = safe(restocked + units)?;
                continue;
            }
            id(&device)?;
            match kind.as_str() {
                "grant" => {
                    check(offset == 0)?;
                    allocated = safe(allocated + units)?;
                    accounts.entry(device).or_default().granted += units;
                }
                "spend" | "release" => {
                    intervals.entry(device).or_default().push((offset, units));
                    if kind == "spend" {
                        spent = safe(spent + units)?;
                    } else {
                        returned = safe(returned + units)?;
                    }
                }
                _ => return Err(invalid()),
            }
        }
        for (device, mut spans) in intervals {
            let account = accounts.get_mut(&device).ok_or_else(invalid)?;
            spans.sort_unstable();
            for (offset, amount) in spans {
                check(account.used == offset)?;
                account.used = safe(offset + amount)?;
            }
            check(account.used <= account.granted)?;
        }
        check(restocked <= spent)?;
        let remaining = safe(capacity - (spent - restocked))?;
        let unallocated = safe(remaining - (allocated - spent - returned))?;
        Ok(Self {
            ledger,
            capacity,
            remaining,
            unallocated,
            accounts,
        })
    }
    pub fn capacity(&self) -> i64 {
        self.capacity
    }
    pub fn remaining(&self) -> i64 {
        self.remaining
    }
    pub fn unallocated(&self) -> i64 {
        self.unallocated
    }
    pub fn available(&self, installation: &str) -> i64 {
        self.accounts
            .get(installation)
            .map_or(0, |r| r.granted - r.used)
    }
    pub fn spend(&self, installation: &str, units: i64, request: &str) -> Result<Self> {
        self.apply("spend", installation, units, request)
    }
    pub fn release(&self, installation: &str, units: i64, request: &str) -> Result<Self> {
        self.apply("release", installation, units, request)
    }
    fn apply(&self, kind: &str, device: &str, units: i64, request: &str) -> Result<Self> {
        id(device)?;
        id(request)?;
        check(units > 0)?;
        let key = format!("op:{request}");
        if let Some(previous) = self.ledger.get(&key) {
            let [what, who, _, count]: [String; 4] = serde_json::from_str(previous)?;
            check(what == kind && who == device && count == units.to_string())?;
            return Ok(self.clone());
        }
        let available = self.available(device);
        if units > available {
            return Err(Error::Value(format!(
                "only {available} units allocated to this installation"
            )));
        }
        let cursor = self.accounts[device].used;
        let mut ledger = self.ledger.clone();
        ledger.insert(
            key,
            serde_json::to_string(&[kind, device, &cursor.to_string(), &units.to_string()])?,
        );
        Self::read(ledger)
    }
}
impl ValueCodec for Escrow {
    fn decode(value: &SqlValue) -> Result<Self> {
        Self::read(serde_json::from_str(&String::decode(value)?)?)
    }
    fn sql_value(&self) -> Result<SqlValue> {
        Ok(SqlValue::Text(serde_json::to_string(&self.ledger)?))
    }
}
