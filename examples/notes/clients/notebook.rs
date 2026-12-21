use crate::generated::{MofuInserts, MofuScopes, SCHEMA, notes};
use mofu_sync::{Client, Database, Result};

#[tokio::test]
async fn notebook_walkthrough() -> Result<()> {
    let Ok(server) = std::env::var("MOFU_TEST_SERVER") else {
        return Ok(());
    };
    let folder = tempfile::tempdir()?;
    let path = folder.path().join("demo.sqlite");
    let name = uuid::Uuid::new_v4().to_string();
    let token =
        || async { Ok(std::env::var("MOFU_TEST_TOKEN").unwrap_or_else(|_| "local-test".into())) };

    if let Ok(room) = std::env::var("MOFU_ADOPT_ROOM") {
        let path = std::env::var("MOFU_ADOPT_DB").expect("missing copy of existing database");
        let existing = Database::open(path, SCHEMA, "demo")?;
        let shared = Client::new(existing.clone(), &server, token)?.notebook(&room)?;
        assert_eq!(existing.from(notes::TABLE).count()?, 2);
        assert_eq!(shared.from(notes::TABLE).count()?, 0);
        existing.execute(
            "UPDATE notes SET notebook = ? WHERE id = ? AND notebook IS NULL",
            [room.as_str(), "chosen"],
        )?;
        shared.sync().await?;
    }

    let db = Database::open(path, SCHEMA, "demo")?;
    let home = Client::new(db, &server, token)?.notebook(&name)?;
    let query = home.from(notes::TABLE).order_by(notes::TITLE.asc());
    let mut updates = query.watch();
    assert!(updates.next().await?.is_empty());

    home.insert_notes("first", "Coffee")?;
    home.from(notes::TABLE)
        .filter(notes::ID.eq("first"))
        .update([notes::VIEWS + 1])?;
    assert_eq!(query.first()?.unwrap().views, 1);
    home.sync().await?;

    let reader = Database::in_memory(SCHEMA, "demo")?;
    let other = Client::new(reader, &server, token)?.notebook(&name)?;
    other.sync().await?;
    assert_eq!(other.from(notes::TABLE).first()?.unwrap().views, 1);
    Ok(())
}

#[test]
fn local_notebook() -> Result<()> {
    let db = SCHEMA.in_memory()?;
    let home = db.notebook("home")?;
    home.insert_many([
        notes::input("a", "Coffee").set(notes::DRAFT, Some("Buy filters".into())),
        notes::input("b", "Tea"),
    ])?;
    let saved = home.upsert(notes::input("a", "Espresso"))?;
    assert_eq!(saved.draft.as_deref(), Some("Buy filters"));
    let changed = home
        .from(notes::TABLE)
        .filter(notes::ID.eq("a"))
        .update_returning([notes::VIEWS + 1])?;
    assert_eq!(changed[0].views, 1);
    let note = home.find(notes::key("a"))?;
    assert_eq!(note.unwrap().title, "Espresso");
    Ok(())
}

#[test]
fn validate_note() {
    let input = notes::input("a", "Tea").set(notes::RATING, Some(6.0));
    let Err(mofu_sync::Error::Validation(problem)) = input.validate() else {
        panic!("expected a rating error")
    };
    assert_eq!(problem.issues[0].field, "rating");
    assert_eq!(problem.issues[0].code, "maximum");
}

#[tokio::test]
async fn checked_sql() -> Result<()> {
    use crate::generated::queries;

    let db = SCHEMA.in_memory()?;
    let home = db.notebook("home")?;
    let away = db.notebook("away")?;
    home.insert_notes("tea", "Tea")?;
    away.insert_comments("outside", "tea", "Private")?;

    let request = queries::note_stats(&home, 0, 5);
    let mut updates = request.watch();
    assert!(updates.next().await?.is_empty());
    home.insert_comments("one", "tea", "Hello")?;
    assert_eq!(updates.next().await?[0].replies, 1);
    let stats = request.all()?;
    assert_eq!(stats[0].title, "Tea");

    assert_eq!(queries::by_title(&home, None).all()?.len(), 1);
    assert!(queries::by_title(&home, Some("Coffee".into())).all()?.is_empty());
    let buckets = queries::view_buckets(&home, 2).all()?;
    assert_eq!(buckets.iter().map(|b| b.total).collect::<Vec<_>>(), [1, 0, 0]);
    queries::save_preference(&db, 1, "light")?;
    let saved = queries::save_preference(&db, 1, "dark")?;
    assert_eq!(saved[0].value, "dark");
    assert_eq!(queries::settings(&db).all()?[0].value, "dark");
    queries::remove_preference(&db, 1)?;
    assert!(queries::settings(&db).all()?.is_empty());
    Ok(())
}
