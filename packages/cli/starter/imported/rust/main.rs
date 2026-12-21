#[path = "../generated/mofu.rs"]
mod generated;

// pnpm preview supplies a temporary SQLite backup. pnpm rust uses memory.
fn main() -> mofu_sync::Result<()> {
    let db = match std::env::var_os("MOFU_PREVIEW_SNAPSHOT") {
        Some(path) => generated::SCHEMA.open(path)?,
        None => generated::SCHEMA.in_memory()?,
    };
    let tables = db.sql(
        "SELECT name FROM sqlite_schema WHERE type = 'table'
         AND name NOT GLOB 'sqlite_*' AND name NOT GLOB 'mofu_*' AND name NOT GLOB '_mofu_*'
         ORDER BY name",
        [],
    )?;
    for table in tables {
        println!("{}", table.decode::<String>(0)?);
    }

    // sample
    Ok(())
}
