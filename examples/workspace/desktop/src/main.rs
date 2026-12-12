mod entities;

use entities::{message, reaction, task};
use mofu_seaorm::{Mofu, Status, Table, Why};
use sea_orm::{ActiveModelTrait, ActiveValue::Set, Database, DatabaseConnection, EntityTrait};

async fn session_token() -> Option<String> {
    None
}

async fn start(db: DatabaseConnection) -> Result<Mofu, mofu_seaorm::Error> {
    // The app has opened its database and run its migrations.
    Mofu::builder(db)
        .server("https://workspace.example/sync")
        .token(session_token)
        .schema(1)
        .table(
            Table::of(task::Entity)
                .actor(task::Column::Workspace)
                .counter(task::Column::Votes),
        )
        .table(
            Table::of(message::Entity)
                .actor(message::Column::Workspace)
                .partition(message::Column::ChannelId)
                .paged(),
        )
        .table(
            Table::of(reaction::Entity)
                .actor(reaction::Column::Workspace)
                .goes_with(message::Entity, [reaction::Column::MessageId]),
        )
        .start()
        .await
}

async fn open_channel(sync: &Mofu, db: &DatabaseConnection) -> Result<(), Box<dyn std::error::Error>> {
    // Hold a workspace: its tasks arrive whole, its messages by the channel.
    let workspace = sync.open("workspaces/design-team").await?;
    let channel = workspace.partition(message::Entity, "development");

    // The newest page now, and every new message from here on.
    channel.want().await?;

    // The person scrolls up.
    let held = channel.older().await?;
    if held.from_the_first {
        // Nothing older to ask for: the app shows the start of the channel.
    }

    // Reading is the app's own, through SeaORM, as before.
    let _messages = message::Entity::find().all(db).await?;

    // A search of the app's own server gave a key: bring that message in.
    workspace.fetch(message::Entity, ["m-8d2f".to_owned()]).await?;

    // The person leaves the channel.
    channel.let_go().await?;
    Ok(())
}

async fn write_offline(db: &DatabaseConnection) -> Result<(), sea_orm::DbErr> {
    // An ordinary write. A trigger records it in the same transaction, and
    // Mofu sends it when it can. Nothing of Mofu's is called.
    message::ActiveModel {
        id: Set("m-41c7".to_owned()), // made here, at random
        workspace: Set("workspaces/design-team".to_owned()),
        channel_id: Set("development".to_owned()),
        author: Set("charlie".to_owned()),
        body: Set("Sounds good!".to_owned()),
    }
    .insert(db)
    .await?;
    Ok(())
}

async fn listen(sync: &Mofu) -> Result<(), Box<dyn std::error::Error>> {
    // A change that did not hold. The row is already as the server has it;
    // this is for telling the person.
    let mut told = sync.told();
    while let Ok(t) = told.recv().await {
        match t.why {
            Why::Rejected(reason) => eprintln!("{} was not saved: {reason}", t.table),
            Why::Gone => eprintln!("{} was deleted before your change arrived", t.table),
            Why::Removed => eprintln!("a change to {} may not have been saved", t.table),
        }
    }
    Ok(())
}

async fn badge(sync: &Mofu) -> Result<(), Box<dyn std::error::Error>> {
    let workspace = sync.open("workspaces/design-team").await?;
    let mut status = workspace.status();
    while status.changed().await.is_ok() {
        match *status.borrow() {
            Status::Synced => println!("Synced"),
            Status::Syncing => println!("Syncing"),
            Status::Offline => println!("Offline"),
            Status::UpdateNeeded => println!("Update the app to go on syncing"),
            Status::Refused => println!("You are no longer in this workspace"),
        }
    }
    Ok(())
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let db = Database::connect("sqlite://workspace.db?mode=rwc").await?;
    let sync = start(db.clone()).await?;
    open_channel(&sync, &db).await?;
    write_offline(&db).await?;
    tokio::try_join!(listen(&sync), badge(&sync))?;
    Ok(())
}
