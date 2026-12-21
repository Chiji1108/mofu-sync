use mofu_sync::{Database, Error};
use std::{env, error::Error as StdError};
use workspace_desktop::{
    Workspace,
    sync_gen::{SCHEMA, my_tasks},
};

#[tokio::main]
async fn main() -> Result<(), Box<dyn StdError>> {
    let origin = env::var("MOFU_WORKSPACE_URL")?;
    let account = env::var("MOFU_ACCOUNT")?;
    let id = env::var("MOFU_WORKSPACE")?;
    let file = env::var("MOFU_ACCOUNT_FILE")?;
    let db = Database::open(file, SCHEMA, &account)?;
    let session = Workspace::new(db, &origin, &account, &id, || async {
        env::var("MOFU_LOGIN").map_err(|_| Error::NotSignedIn)
    })?;
    let mut feed = session
        .db
        .from(my_tasks::TABLE)
        .order_by(my_tasks::TITLE.asc())
        .watch();
    tokio::try_join!(
        session.person.hold(std::time::Duration::from_secs(30)),
        async {
            while let Some(rows) = futures_util::StreamExt::next(&mut feed).await {
                let rows = rows?;
                println!("Assigned tasks ({})", rows.len());
                for row in rows {
                    println!("[{}] {}", if row.done { "x" } else { " " }, row.title);
                }
            }
            Ok::<(), Error>(())
        }
    )?;
    Ok(())
}
