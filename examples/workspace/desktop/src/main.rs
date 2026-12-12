mod entities;
mod sync_gen;

use entities::{message, reaction, task};
use mofu_seaorm::{Holds, Mofu, Outcome, Status};
use sea_orm::{ActiveModelTrait, ActiveValue::Set, Database, DatabaseConnection, EntityTrait};

async fn session_token() -> Option<String> {
    None
}

async fn start(db: DatabaseConnection) -> Result<Mofu, mofu_seaorm::Error> {
    // The app has opened its database and run its migrations.
    Mofu::builder(db)
        .server("https://workspace.example/sync")
        .token(session_token)
        // What is synced, and how, is in the generated definition. The app
        // says which of its entities hold it, and the column for the actor.
        .holds(
            Holds::of(&sync_gen::WORKSPACE)
                .table(task::Entity)
                .table(message::Entity)
                .table(reaction::Entity)
                .actor("workspace"),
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
        author: Set("dana".to_owned()),
        body: Set("Sounds good!".to_owned()),
    }
    .insert(db)
    .await?;
    Ok(())
}

async fn listen(sync: &Mofu) -> Result<(), Box<dyn std::error::Error>> {
    // An operation that was not applied. The row is already as the server has it;
    // this is for telling the person.
    let mut outcomes = sync.outcomes();
    while let Ok(t) = outcomes.recv().await {
        match t.outcome {
            Outcome::Rejected(reason) => eprintln!("{} was not saved: {reason}", t.table),
            Outcome::Gone => eprintln!("{} was deleted before your change arrived", t.table),
            Outcome::Removed => eprintln!("a change to {} may not have been saved", t.table),
            Outcome::Reset(_) => eprintln!("a change to {} was not sent, and will not be", t.table),
        }
    }
    Ok(())
}

async fn badge(sync: &Mofu) -> Result<(), Box<dyn std::error::Error>> {
    let workspace = sync.open("workspaces/design-team").await?;
    let mut status = workspace.status();
    // The status as it is now, then each change: a receiver does not wait for a value it already holds.
    loop {
        let now = status.borrow_and_update().clone();
        match now {
            Status::Synced => println!("Synced"),
            Status::Syncing => println!("Syncing"),
            Status::Offline => println!("Offline"),
            Status::Incompatible => println!("This version cannot sync just now. Update the app if you can"),
            Status::Refused => println!("You are no longer in this workspace"),
            // The database may be a copy. The app asks, then goes on as a new client.
            Status::ClientUnconfirmed => {
                println!("This copy of your data came from elsewhere. Changes not yet synced will not be sent");
                sync.start_as_new_client().await?;
            }
        }
        if status.changed().await.is_err() {
            return Ok(());
        }
    }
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
