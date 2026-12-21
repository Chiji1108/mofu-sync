use mofu_sync::{Error, Result, SqlValue, ValueCodec};

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ColorCode(String);

impl ColorCode {
    pub fn new(hex: &str) -> Result<Self> {
        if hex.len() != 7
            || !hex.starts_with('#')
            || !hex[1..]
                .bytes()
                .all(|c| c.is_ascii_digit() || (b'A'..=b'F').contains(&c))
        {
            return Err(Error::Value("Expected #RRGGBB".into()));
        }
        Ok(Self(hex.to_owned()))
    }

    pub fn hex(&self) -> &str {
        &self.0
    }
}

impl ValueCodec for ColorCode {
    fn decode(value: &SqlValue) -> Result<Self> {
        Self::new(&String::decode(value)?)
    }

    fn sql_value(&self) -> Result<SqlValue> {
        Ok(SqlValue::Text(self.0.clone()))
    }
}
