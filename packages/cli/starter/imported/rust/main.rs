#[path = "../generated/mofu.rs"]
mod generated;

// Recreate the imported schema in memory. The original stays in place.
fn main() -> mofu_sync::Result<()> {
    let db = generated::SCHEMA.in_memory()?;
    let tables = db.sql(
        "SELECT name FROM sqlite_schema WHERE type = 'table'
         AND name NOT GLOB 'sqlite_*' AND name NOT GLOB 'mofu_*' AND name NOT GLOB '_mofu_*'
         ORDER BY name",
        [],
    )?;
    for table in tables {
        println!("{}", table.decode::<String>(0)?);
    }
    Ok(())
}
