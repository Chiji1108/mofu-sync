use crate::{
    Error, Result, pb,
    store::{Projection, list, text},
};
use pb::{cell, from_device, operation, value, write};
use prost::Message;
use serde_json::{Map, Value as Json, json};
use std::collections::HashMap;

pub(crate) const TYPE: &str = "application/vnd.mofu.sync";
pub(crate) const MAX_FRAME: usize = 32 * 1024 * 1024;

pub(crate) fn encode(body: &mut Vec<u8>, message: from_device::Message) -> Result<()> {
    let bytes = pb::FromDevice {
        message: Some(message),
    }
    .encode_to_vec();
    if bytes.is_empty() || bytes.len() > MAX_FRAME {
        return Err(Error::Value("invalid frame size".into()));
    }
    body.extend_from_slice(&(bytes.len() as u32).to_be_bytes());
    body.extend_from_slice(&bytes);
    Ok(())
}
pub(crate) fn num(v: &Json) -> Result<u64> {
    v.as_u64()
        .ok_or_else(|| Error::Value("expected an unsigned integer".into()))
}
pub(crate) fn hello(row: &Json, def: &Projection) -> Result<pb::Hello> {
    let account = text(row, "account")?.to_owned();
    if account.is_empty() {
        return Err(Error::NotSignedIn);
    }
    Ok(pb::Hello {
        contract: hex::decode(&def.digest)?,
        client: text(row, "client")?.to_owned(),
        account,
        actor: row["actor"].as_str().map(str::to_owned),
        cursor: row["cursor"].as_u64(),
        synced_identity: row["syncedIdentity"].as_str().map(str::to_owned),
    })
}
pub(crate) fn value(v: &Json, blob: bool) -> Result<pb::Value> {
    use value::Kind::*;
    let kind = match v {
        Json::Null => None,
        Json::Number(n) => Some(if let Some(i) = n.as_i64() {
            Integer(i)
        } else {
            Real(
                n.as_f64()
                    .ok_or_else(|| Error::Value("number out of range".into()))?,
            )
        }),
        Json::String(s) if blob => Some(Blob(hex::decode(s)?)),
        Json::String(s) => Some(Text(s.clone())),
        _ => return Err(Error::Value("expected a SQLite value".into())),
    };
    Ok(pb::Value { kind })
}
fn cell_value(v: pb::Value) -> Option<cell::Value> {
    v.kind.map(|k| match k {
        value::Kind::Integer(n) => cell::Value::Integer(n),
        value::Kind::Real(n) => cell::Value::Real(n),
        value::Kind::Text(s) => cell::Value::Text(s),
        value::Kind::Blob(b) => cell::Value::Blob(b),
    })
}
pub(crate) fn json_value(v: pb::Value) -> Json {
    match v.kind {
        None => Json::Null,
        Some(value::Kind::Integer(n)) => json!(n),
        Some(value::Kind::Real(n)) => json!(n),
        Some(value::Kind::Text(s)) => json!(s),
        Some(value::Kind::Blob(b)) => json!(hex::encode(b)),
    }
}
fn map_entry(key: &str, v: &Json) -> Result<write::Entry> {
    use write::entry::Value;
    let item = if let Some(b) = v.as_bool() {
        Some(Value::Truth(b))
    } else {
        match value(v, false)?.kind {
            None => None,
            Some(value::Kind::Integer(n)) => Some(Value::Integer(n)),
            Some(value::Kind::Real(n)) => Some(Value::Real(n)),
            Some(value::Kind::Text(s)) => Some(Value::Text(s)),
            _ => return Err(Error::Value("expected scalar map entry".into())),
        }
    };
    Ok(write::Entry {
        key: key.to_owned(),
        value: item,
    })
}
fn values(xs: &[Json]) -> Result<Vec<pb::Value>> {
    xs.iter().map(|v| value(v, false)).collect()
}
pub(crate) fn key(v: &[Json]) -> Result<pb::Key> {
    Ok(pb::Key { values: values(v)? })
}

pub(crate) fn push(batch: &Json, def: &Projection) -> Result<pb::Push> {
    let mut push = pb::Push {
        batch: num(&batch["batch"])?,
        ..Default::default()
    };
    for span in list(batch, "own")? {
        push.own.push(pb::Span {
            after: num(&span[0])?,
            through: num(&span[1])?,
        });
    }
    let mut names = HashMap::new();
    for op in list(batch, "ops")? {
        let table = text(op, "table")?;
        if !names.contains_key(table) {
            let spec = def
                .tables
                .get(table)
                .ok_or_else(|| Error::Schema(format!("unknown table {table}")))?;
            names.insert(table, push.names.len());
            let columns = list(spec, "columns")?
                .iter()
                .map(|c| Ok(text(c, "name")?.to_owned()))
                .collect::<Result<_>>()?;
            push.names.push(pb::Names {
                table: table.into(),
                columns,
            });
        }
        let index = names[table];
        let cols = &push.names[index].columns;
        let blobs = &def.blobs[table];
        let at = op["at"].as_i64();
        let kind = match text(op, "kind")? {
            "insert" => {
                let mut cells = Vec::new();
                for (i, c) in cols.iter().enumerate() {
                    if let Some(v) = op["values"].get(c) {
                        cells.push(pb::Cell {
                            column: i as u32,
                            value: cell_value(value(v, blobs.contains(c))?),
                        });
                    }
                }
                operation::Kind::Insert(operation::Insert {
                    values: cells,
                    after: op["after"].as_str().map(hex::decode).transpose()?,
                    parent: op["parent"].as_str().map(hex::decode).transpose()?,
                    seen: num(&op["seen"])?,
                    at,
                })
            }
            "update" => {
                let mut writes = Vec::new();
                for (i, c) in cols.iter().enumerate() {
                    for field in ["values", "amounts", "elements", "entries", "payloads"] {
                        let Some(v) = op[field].get(c) else { continue };
                        let kind = match field {
                            "values" => write::Kind::Assign(write::Assign {
                                value: Some(value(&v["value"], blobs.contains(c))?),
                                base: num(&v["base"])?,
                            }),
                            "amounts" => write::Kind::Amount(value(&v["amount"], false)?),
                            "elements" => write::Kind::Elements(write::Elements {
                                added: values(list(v, "added")?)?,
                                removed: values(list(v, "removed")?)?,
                            }),
                            "entries" => {
                                let map = v["set"]
                                    .as_object()
                                    .ok_or_else(|| Error::Value("expected a map".into()))?;
                                write::Kind::Entries(write::Entries {
                                    set: map
                                        .iter()
                                        .map(|(k, v)| map_entry(k, v))
                                        .collect::<Result<_>>()?,
                                    removed: serde_json::from_value(v["removed"].clone())?,
                                })
                            }
                            _ => write::Kind::Payload(hex::decode(text(v, "payload")?)?),
                        };
                        writes.push(pb::Write {
                            column: i as u32,
                            on: v["on"].as_u64(),
                            kind: Some(kind),
                        });
                    }
                }
                operation::Kind::Update(operation::Update { at, writes })
            }
            "delete" => operation::Kind::Delete(operation::Delete {}),
            _ => return Err(Error::Value("unknown operation kind".into())),
        };
        push.operations.push(pb::Operation {
            seq: num(&op["seq"])?,
            table: index as u32,
            key: Some(key(list(op, "key")?)?),
            r#gen: hex::decode(text(op, "gen")?)?,
            atomic: op["atomic"].as_u64(),
            kind: Some(kind),
        })
    }
    Ok(push)
}

pub(crate) fn change(c: pb::Change, names: &[pb::Names]) -> Result<Json> {
    let name = names
        .get(c.table as usize)
        .ok_or_else(|| Error::Protocol("table index out of range".into()))?;
    let col = |id: u32| {
        name.columns
            .get(id as usize)
            .cloned()
            .ok_or_else(|| Error::Protocol("column index out of range".into()))
    };
    let key = c.key.ok_or_else(|| Error::Protocol("missing key".into()))?;
    let mut row = json!({"table":name.table,"key":key.values.into_iter().map(json_value).collect::<Vec<_>>(),"gen":hex::encode(c.r#gen)});
    let written = match c.kind {
        Some(pb::change::Kind::Delete(_)) => {
            row["kind"] = json!("delete");
            return Ok(row);
        }
        Some(pb::change::Kind::Insert(v)) => {
            row["kind"] = json!("insert");
            row["arrival"] = json!(v.arrival);
            v.written
        }
        Some(pb::change::Kind::Update(v)) => {
            row["kind"] = json!("update");
            v.written
        }
        None => return Err(Error::Protocol("missing change kind".into())),
    }
    .unwrap_or_default();
    let mut values = Map::new();
    for cell in written.values {
        let v = match cell.value {
            None => Json::Null,
            Some(cell::Value::Integer(n)) => json!(n),
            Some(cell::Value::Real(n)) => json!(n),
            Some(cell::Value::Text(s)) => json!(s),
            Some(cell::Value::Blob(b)) => json!(hex::encode(b)),
        };
        values.insert(col(cell.column)?, v);
    }
    row["values"] = Json::Object(values);
    for (name, versions) in [
        ("versions", written.versions),
        ("restarted", written.restarted),
    ] {
        let mut map = Map::new();
        for item in versions {
            map.insert(col(item.column)?, json!(item.version));
        }
        row[name] = Json::Object(map);
    }
    row["gens"] = Json::Array(
        written
            .gens
            .into_iter()
            .map(|g| json!(hex::encode(g)))
            .collect(),
    );
    Ok(row)
}

pub(crate) fn info(w: &pb::Welcome, c: &pb::Changes) -> Result<Json> {
    let mut info =
        json!({"actor":w.actor,"identity":w.identity,"version":c.version,"after":c.after});
    if let Some(b) = c.batch {
        info["batch"] = json!({"number":b.number,"after":b.after,"version":b.version});
        let mut results = Vec::new();
        for result in &c.results {
            use pb::result::Outcome;
            let tag = match result.outcome() {
                Outcome::Applied => "applied",
                Outcome::Rejected => "rejected",
                Outcome::Reset => "reset",
                Outcome::Gone => "gone",
                Outcome::Unspecified => {
                    return Err(Error::Protocol("missing operation outcome".into()));
                }
            };
            results.push(json!([result.seq, tag, result.reason]));
        }
        info["results"] = Json::Array(results);
    }
    Ok(info)
}
