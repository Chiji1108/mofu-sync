mod entities;
mod sync_gen;

use std::path::Path;

use entities::{file, message, reaction, task};
use mofu_seaorm::{arrival, is_pending, About, AttachmentLocation, Connection, Failure, HeldRange, Mofu, Reference, Stopped, SyncedTables};
use sea_orm::{
    sea_query::NullOrdering, ActiveModelTrait, ActiveValue::Set, ColumnTrait, Database, DatabaseConnection, EntityTrait,
    Order, QueryFilter, QueryOrder, TransactionTrait,
};

async fn session_token() -> Option<String> {
    None
}

async fn start(db: DatabaseConnection, me: &str) -> Result<Mofu, mofu_seaorm::Error> {
    // The app has opened its database and run its migrations: a file of the person's own, `me`.
    Mofu::builder(db)
        .identity(me)
        .server("https://workspace.example/sync")
        .token(session_token)
        .tables(
            SyncedTables::of(&sync_gen::WORKSPACE)
                .table(task::Entity)
                .table(message::Entity)
                .table(reaction::Entity)
                .table(file::Entity),
        )
        // Where this machine keeps the bytes of photos, videos and documents.
        .attachments("files", None)
        .start()
        .await
}

async fn open_channel(sync: &Mofu, db: &DatabaseConnection) -> Result<(), Box<dyn std::error::Error>> {
    // Hold a workspace: its tasks arrive whole, its messages by the channel.
    let channel = sync.actor(&sync_gen::WORKSPACE, "design-team").partition(message::Entity, "development");

    // The newest page now, and every new message, until `_held` is dropped.
    let _held = channel.hold();
    channel.load_newest().await?;

    // The person scrolls up.
    if channel.ranges().borrow().first().is_some_and(HeldRange::has_older) {
        channel.load_older(None).await?;
    }

    // Reading is the app's own, through SeaORM, as before: in the order the
    // messages reached the server, and last what it has not confirmed.
    let _messages = message::Entity::find()
        .filter(message::Column::ChannelId.eq("development"))
        .order_by_with_nulls(arrival(message::Entity, message::Column::Workspace), Order::Asc, NullOrdering::Last)
        .all(db)
        .await?;

    // A search of the app's own server gave a key: bring that message in.
    sync.actor(&sync_gen::WORKSPACE, "design-team").load_rows(message::Entity, ["m-8d2f".to_owned()]).await?;
    Ok(())
}

async fn waiting(db: &DatabaseConnection) -> Result<Vec<message::Model>, sea_orm::DbErr> {
    // Those with a change the server has not answered.
    message::Entity::find()
        .filter(is_pending(message::Entity, message::Column::Workspace))
        .all(db)
        .await
}

async fn write_offline(db: &DatabaseConnection) -> Result<(), sea_orm::DbErr> {
    // An ordinary write. A trigger records it in the same transaction, and
    // Mofu sends it when it can. Nothing of Mofu's is called.
    message::ActiveModel {
        id: Set("m-41c7".to_owned()), // made here, at random
        workspace: Set("design-team".to_owned()),
        channel_id: Set("development".to_owned()),
        author: Set("dana".to_owned()),
        body: Set("Sounds good!".to_owned()),
    }
    .insert(db)
    .await?;
    Ok(())
}

// A message with a document. The rows are written at once, as any rows are,
// and are with everyone in a moment. The bytes follow, and until they
// reach the server this machine alone has them.
async fn send_file(sync: &Mofu, db: &DatabaseConnection, document: &Path) -> Result<(), Box<dyn std::error::Error>> {
    let workspace = sync.actor(&sync_gen::WORKSPACE, "design-team");
    // Copied into this machine's store. Nothing waits for the server.
    let about = About { name: document.file_name().and_then(|name| name.to_str()), ..Default::default() };
    let reference = workspace.attachments().create(document, "application/pdf", about).await?;
    let tx = db.begin().await?;
    message::ActiveModel {
        id: Set("m-77aa".to_owned()),
        workspace: Set("design-team".to_owned()),
        channel_id: Set("development".to_owned()),
        author: Set("dana".to_owned()),
        body: Set(String::new()),
    }
    .insert(&tx)
    .await?;
    file::ActiveModel {
        id: Set("f-19c0".to_owned()),
        workspace: Set("design-team".to_owned()),
        message_id: Set("m-77aa".to_owned()),
        kind: Set("file".to_owned()),
        file: Set(reference.json()),
        poster: Set(None),
    }
    .insert(&tx)
    .await?;
    tx.commit().await?;
    Ok(())
}

// To open a file it must be on this machine: bring it, and get its path.
async fn open_file(sync: &Mofu, row: &file::Model) -> Result<Option<std::path::PathBuf>, Box<dyn std::error::Error>> {
    let reference = Reference::parse(&row.file)?;
    let workspace = sync.actor(&sync_gen::WORKSPACE, &row.workspace);
    let mut location = workspace.attachments().location(&reference);
    let location = location.wait_for(Option::is_some).await?.clone();
    Ok(match location {
        Some(AttachmentLocation::Device(path)) => Some(path),
        Some(AttachmentLocation::Server { .. }) => Some(workspace.attachments().download(&reference).await?),
        // The row is here before its bytes are.
        _ => None,
    })
}

async fn listen(sync: &Mofu) -> Result<(), Box<dyn std::error::Error>> {
    // An operation that was not applied. The row is already as the server has it;
    // this is for telling the person.
    let mut failed = sync.failed_changes();
    while let Ok(change) = failed.next().await {
        match change.failure {
            Failure::Rejected(reason) => eprintln!("{} was not saved: {reason}", change.table),
            Failure::RowDeleted => eprintln!("{} was deleted before your change arrived", change.table),
            Failure::Unknown => eprintln!("a change to {} may not have been saved", change.table),
            Failure::NotSent => eprintln!("a change to {} was not sent, and will not be", change.table),
        }
    }
    Ok(())
}

async fn badge(sync: &Mofu) -> Result<(), Box<dyn std::error::Error>> {
    let workspace = sync.actor(&sync_gen::WORKSPACE, "design-team");
    let mut connection = workspace.connection();
    // As it is now, then each change: a receiver does not wait for a value it already holds.
    loop {
        let now = *connection.borrow_and_update();
        match now {
            Connection::Connecting => println!("Connecting"),
            Connection::Synced => println!("Synced"),
            Connection::Syncing => println!("Syncing"),
            Connection::Offline => println!("Offline"),
            Connection::Incompatible => println!("This version cannot sync just now. Update the app if you can"),
            Connection::Stopped(Stopped::Unauthenticated) => println!("Sign in again to sync"),
            Connection::Stopped(Stopped::NoAccess) => println!("You no longer have access to this workspace"),
            Connection::Stopped(Stopped::Deleted) => println!("This workspace was deleted"),
            Connection::Stopped(Stopped::Removed) => println!("This workspace was removed from this computer"),
        }
        if connection.changed().await.is_err() {
            return Ok(());
        }
    }
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let db = Database::connect("sqlite://workspace.db?mode=rwc").await?;
    let sync = start(db.clone(), "charlie").await?;
    open_channel(&sync, &db).await?;
    write_offline(&db).await?;
    println!("{} not synced yet", waiting(&db).await?.len());
    send_file(&sync, &db, Path::new("plan.pdf")).await?;
    for row in file::Entity::find().all(&db).await? {
        open_file(&sync, &row).await?;
    }
    tokio::try_join!(listen(&sync), badge(&sync))?;
    Ok(())
}
