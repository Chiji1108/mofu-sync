//! Point search on portable SQLite without optional math functions.
#![forbid(unsafe_code)]
use mofu_sync::{Column, Error, Filter, Result, SqlValue, ValueCodec};

const RADIUS: f64 = 6_371_008.8;
fn invalid() -> Error {
    Error::Value("invalid point or geographic bounds".into())
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct GeoPoint {
    latitude: f64,
    longitude: f64,
}
impl GeoPoint {
    pub fn new(latitude: f64, longitude: f64) -> Result<Self> {
        if latitude.abs() <= 90.0 && longitude.abs() <= 180.0 {
            Ok(Self {
                latitude,
                longitude,
            })
        } else {
            Err(invalid())
        }
    }
    pub fn latitude(&self) -> f64 {
        self.latitude
    }
    pub fn longitude(&self) -> f64 {
        self.longitude
    }
    fn vector(&self) -> [f64; 3] {
        let (a, b) = self.latitude.to_radians().sin_cos();
        let (c, d) = self.longitude.to_radians().sin_cos();
        [b * d, b * c, a]
    }
    pub fn distance_to(&self, other: &Self) -> f64 {
        let d = self
            .vector()
            .into_iter()
            .zip(other.vector())
            .map(|(x, y)| (x - y).powi(2))
            .sum::<f64>();
        2.0 * RADIUS * (d.sqrt() / 2.0).min(1.0).asin()
    }
}
impl ValueCodec for GeoPoint {
    fn decode(value: &SqlValue) -> Result<Self> {
        let p: [f64; 5] = serde_json::from_str(&String::decode(value)?)?;
        let point = Self::new(p[1], p[0])?;
        if point
            .vector()
            .iter()
            .zip(&p[2..])
            .any(|(a, b)| (a - b).abs() > 1e-12)
        {
            return Err(invalid());
        }
        Ok(point)
    }
    fn sql_value(&self) -> Result<SqlValue> {
        let [x, y, z] = self.vector();
        Ok(SqlValue::Text(serde_json::to_string(&[
            self.longitude,
            self.latitude,
            x,
            y,
            z,
        ])?))
    }
}

#[derive(Clone, Copy, Debug)]
pub struct GeoBounds {
    south: f64,
    north: f64,
    west: f64,
    east: f64,
}
impl GeoBounds {
    pub fn new(south: f64, north: f64, west: f64, east: f64) -> Result<Self> {
        GeoPoint::new(south, west)?;
        GeoPoint::new(north, east)?;
        if south > north {
            return Err(invalid());
        }
        Ok(Self {
            south,
            north,
            west,
            east,
        })
    }
}
pub trait SpatialColumn<R> {
    fn within(self, bounds: GeoBounds) -> Filter<R>;
    fn near(self, center: GeoPoint, metres: f64) -> Result<Filter<R>>;
}
pub trait PointValue: ValueCodec {}
impl PointValue for GeoPoint {}
impl PointValue for Option<GeoPoint> {}
impl<R, T: PointValue> SpatialColumn<R> for Column<R, T> {
    fn within(self, b: GeoBounds) -> Filter<R> {
        let name = self.sql_name();
        let lat = format!("json_extract({name}, '$[1]')");
        let lon = format!("json_extract({name}, '$[0]')");
        let op = if b.west > b.east { "OR" } else { "AND" };
        self.predicate(
            format!("{lat} BETWEEN ? AND ? AND ({lon} >= ? {op} {lon} <= ?)"),
            [b.south, b.north, b.west, b.east]
                .into_iter()
                .map(SqlValue::Real)
                .collect(),
        )
    }
    fn near(self, center: GeoPoint, metres: f64) -> Result<Filter<R>> {
        if !metres.is_finite() || metres < 0.0 {
            return Err(invalid());
        }
        let name = self.sql_name();
        let angle = (metres / RADIUS).min(std::f64::consts::PI);
        let arc = angle.to_degrees() + 1e-12;
        let mut args = vec![center.latitude - arc, center.latitude + arc];
        let mut terms = vec![];
        for (i, coord) in center.vector().into_iter().enumerate() {
            let part = format!("json_extract({name}, '$[{}]')", i + 2);
            terms.push(format!("({part} - ?) * ({part} - ?)"));
            args.extend([coord, coord]);
        }
        args.push((2.0 * (angle / 2.0).sin() + 2e-12).powi(2));
        Ok(self.predicate(
            format!(
                "json_extract({name}, '$[1]') BETWEEN ? AND ? AND {} <= ?",
                terms.join(" + ")
            ),
            args.into_iter().map(SqlValue::Real).collect(),
        ))
    }
}
