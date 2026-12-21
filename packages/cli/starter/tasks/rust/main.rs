#[path = "../generated/mofu.rs"]
mod generated;

use generated::{SCHEMA, todos};
use std::time::{SystemTime, UNIX_EPOCH};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let db = SCHEMA.open("tasks-rust.sqlite")?;
    let now = SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis();
    let task = db.upsert(todos::input("a", "Buy tea", now.try_into()?))?;
    println!("{}", task.done);

    let pending = db
        .from(todos::TABLE)
        .filter(todos::DONE.eq(false))
        .order_by(todos::CREATED_AT.asc());
    for row in pending.all()? {
        println!("{}", row.title);
    }
    Ok(())
}
