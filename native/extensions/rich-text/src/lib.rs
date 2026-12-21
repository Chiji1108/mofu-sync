//! An immutable document. Selection offsets count Unicode scalar values.
#![forbid(unsafe_code)]
use mofu_operations::{Log, Sequence, check};
use mofu_sync::{Error, Result, SqlValue, ValueCodec};
use std::{collections::BTreeMap, ops::Range, sync::Arc};

pub type Marks = BTreeMap<String, String>;
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Run {
    pub text: String,
    pub marks: Marks,
}
#[derive(Clone, Debug, PartialEq, Eq)]
struct Glyph {
    id: Arc<str>,
    offset: usize,
    ch: char,
    marks: Arc<Marks>,
    deleted: bool,
}
impl Glyph {
    fn anchor(&self) -> String {
        format!("{}:{}", self.id, self.offset)
    }
}

fn valid(name: &str) -> Result<()> {
    check(
        (1..=63).contains(&name.len())
            && name.as_bytes()[0].is_ascii_alphabetic()
            && name
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-')),
    )
}
fn invalid() -> Error {
    Error::Value("invalid text range".into())
}
fn index(value: &str) -> Result<usize> {
    let number: usize = value.parse().map_err(|_| invalid())?;
    check(number.to_string() == value)?;
    Ok(number)
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct RichText {
    log: Log,
    glyphs: Vec<Glyph>,
}
impl RichText {
    fn read(log: Log) -> Result<Self> {
        let mut sequence = Sequence::<Glyph>::default();
        let mut work = 0;
        log.each(|id, op| {
            if op[0] == "i" {
                check(op.len() >= 3 && op.len() % 2 == 1 && !op[2].is_empty())?;
                let mut marks = Marks::new();
                for pair in op[3..].as_chunks::<2>().0 {
                    valid(&pair[0])?;
                    marks.insert(pair[0].clone(), pair[1].clone());
                }
                let marks = Arc::new(marks);
                let mut parent = op[1].clone();
                let id: Arc<str> = Arc::from(id);
                for (offset, ch) in op[2].chars().enumerate() {
                    check(sequence.entries.len() < 65536)?;
                    let glyph = Glyph {
                        id: id.clone(),
                        offset,
                        ch,
                        marks: marks.clone(),
                        deleted: false,
                    };
                    let key = glyph.anchor();
                    sequence.insert(&key, &parent, glyph)?;
                    parent = key;
                }
            } else {
                let skip = match op[0].as_str() {
                    "d" => 1,
                    "u" => 2,
                    "m" => 3,
                    _ => return Err(invalid()),
                };
                check(op.len() > skip)?;
                if skip != 1 {
                    valid(&op[1])?
                }
                for span in &op[skip..] {
                    let args = span.split(':').collect::<Vec<_>>();
                    check(args.len() == 3)?;
                    let start = index(args[1])?;
                    let n = index(args[2])?;
                    check(start <= 65536 && n > 0 && n <= 65536 - start)?;
                    for i in start..start + n {
                        let g = sequence
                            .entries
                            .get_mut(&format!("{}:{i}", args[0]))
                            .ok_or_else(invalid)?;
                        if skip == 1 {
                            g.deleted = true;
                        } else {
                            work += g.marks.len() + 1;
                            check(work <= 1_000_000)?;
                            let marks = Arc::make_mut(&mut g.marks);
                            if skip == 2 {
                                marks.remove(&op[1]);
                            } else {
                                marks.insert(op[1].clone(), op[2].clone());
                            }
                        }
                    }
                }
            }
            Ok(())
        })?;
        let mut glyphs = vec![];
        sequence.walk(|_, g| {
            if !g.deleted {
                glyphs.push(g)
            }
        });
        Ok(Self { log, glyphs })
    }
    pub fn len(&self) -> usize {
        self.glyphs.len()
    }
    pub fn is_empty(&self) -> bool {
        self.glyphs.is_empty()
    }
    pub fn text(&self) -> String {
        self.glyphs.iter().map(|g| g.ch).collect()
    }
    pub fn runs(&self) -> Vec<Run> {
        let mut result: Vec<Run> = vec![];
        for g in &self.glyphs {
            if let Some(last) = result.last_mut()
                && last.marks == *g.marks
            {
                last.text.push(g.ch)
            } else {
                result.push(Run {
                    text: g.ch.to_string(),
                    marks: (*g.marks).clone(),
                })
            }
        }
        result
    }
    pub fn insert(&self, at: usize, text: &str) -> Result<Self> {
        let marks = at
            .checked_sub(1)
            .and_then(|i| self.glyphs.get(i))
            .map(|g| g.marks.as_ref());
        self.insert_with(at, text, marks.unwrap_or(&Marks::new()))
    }
    pub fn insert_with(&self, at: usize, text: &str, marks: &Marks) -> Result<Self> {
        check(at <= self.len())?;
        if text.is_empty() {
            return Ok(self.clone());
        }
        let left = if at == 0 {
            String::new()
        } else {
            self.glyphs[at - 1].anchor()
        };
        let mut op = vec!["i", &left, text];
        for (key, v) in marks {
            op.extend([key.as_str(), v.as_str()])
        }
        Self::read(self.log.append(&op)?)
    }
    pub fn delete(&self, range: Range<usize>) -> Result<Self> {
        self.change(range, vec!["d"])
    }
    pub fn format(&self, range: Range<usize>, name: &str, value: Option<&str>) -> Result<Self> {
        self.change(
            range,
            match value {
                Some(v) => vec!["m", name, v],
                None => vec!["u", name],
            },
        )
    }
    fn change(&self, range: Range<usize>, parts: Vec<&str>) -> Result<Self> {
        check(range.start <= range.end && range.end <= self.len())?;
        if range.is_empty() {
            return Ok(self.clone());
        }
        let mut spans = vec![];
        let mut i = range.start;
        while i < range.end {
            let first = &self.glyphs[i];
            let mut n = 1;
            while i + n < range.end
                && self.glyphs[i + n].id == first.id
                && self.glyphs[i + n].offset == first.offset + n
            {
                n += 1
            }
            spans.push(format!("{}:{n}", first.anchor()));
            i += n;
        }
        let op = parts
            .into_iter()
            .chain(spans.iter().map(String::as_str))
            .collect::<Vec<_>>();
        Self::read(self.log.append(&op)?)
    }
    pub fn merge(&self, other: &Self) -> Result<Self> {
        Self::read(self.log.merge(&other.log)?)
    }
}
impl ValueCodec for RichText {
    fn decode(value: &SqlValue) -> Result<Self> {
        Self::read(Log::decode(value)?)
    }
    fn sql_value(&self) -> Result<SqlValue> {
        self.log.value()
    }
}
