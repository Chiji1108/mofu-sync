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
        if let Ok(baseline) = std::env::var("MOFU_ADOPT_LOCAL") {
            static IMPORT: std::sync::OnceLock<String> = std::sync::OnceLock::new();
            let sql = std::fs::read_to_string(baseline)?;
            let local = mofu_sync::Schema::new(IMPORT.get_or_init(|| sql));
            let existing = local.open(path)?;
            assert!(existing.delivery()?.actors.is_empty());
            assert!(existing.failures()?.is_empty());
            assert_eq!(existing.sql("SELECT title FROM notes", [])?.len(), 2);
            existing.execute("UPDATE notes SET title = title", [])?;
            return Ok(());
        }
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

#[tokio::test]
async fn watch_local_notebook() -> Result<()> {
    let db = SCHEMA.in_memory()?;
    let home = db.notebook("home")?;
    let query = home.from(notes::TABLE);
    let mut updates = query.watch();
    assert!(updates.next().await?.is_empty());

    home.insert_notes("a", "Coffee")?;
    let rows = updates.next().await?;
    assert_eq!(rows[0].title, "Coffee");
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
    use crate::generated::{comments, queries};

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

    let thread = home
        .from(notes::TABLE)
        .include_many(comments::NOTE_RELATION)
        .first()?
        .unwrap();
    assert_eq!(thread.children.len(), 1);
    assert_eq!(thread.children[0].id, "one");
    let outside = away
        .from(comments::TABLE)
        .include(comments::NOTE_RELATION)
        .first()?
        .unwrap();
    assert_eq!(
        outside.related,
        mofu_sync::Related::Unavailable("tea".into())
    );

    assert_eq!(queries::by_title(&home, None).all()?.len(), 1);
    assert!(
        queries::by_title(&home, Some("Coffee".into()))
            .all()?
            .is_empty()
    );
    let selected = queries::picked_notes(&home, &["tea".into(), "cake".into()], 0, 5);
    assert_eq!(selected.all()?[0].title, "Tea");
    assert!(queries::picked_notes(&home, &[], 0, 5).all()?.is_empty());

    let buckets = queries::view_buckets(&home, 2).all()?;
    assert_eq!(
        buckets.iter().map(|b| b.total).collect::<Vec<_>>(),
        [1, 0, 0]
    );
    queries::save_preference(&db, 1, "light")?;
    let saved = queries::save_preference(&db, 1, "dark")?;
    assert_eq!(saved[0].value, "dark");
    assert_eq!(queries::settings(&db).all()?[0].value, "dark");
    queries::remove_preference(&db, 1)?;
    assert!(queries::settings(&db).all()?.is_empty());

    let other = db.notebook("HOME")?;
    other.insert_notes("milk", "Milk")?;
    db.insert_returning(notes::input("draft", "Private"))?;
    let ids = ["milk".into(), "draft".into(), "tea".into()];
    let marked = queries::mark_notes(&home, true, &ids)?;
    assert_eq!(marked.len(), 1);
    assert_eq!(marked[0].id, "tea");
    assert!(marked[0].starred);
    queries::delete_notes(&home, &ids)?;
    assert!(home.find(notes::key("tea"))?.is_none());
    assert!(!other.find(notes::key("milk"))?.unwrap().starred);
    assert!(!db.find(notes::key("draft"))?.unwrap().starred);
    Ok(())
}

#[tokio::test]
async fn grouped_notes() -> Result<()> {
    use mofu_sync::count_rows;
    use notes::{RATING, STARRED, TABLE, TITLE, VIEWS};

    let db = SCHEMA.in_memory()?;
    let home = db.notebook("home")?;
    let grouped = home
        .from(TABLE)
        .select((STARRED, VIEWS.sum(), RATING.avg()))
        .group_by(STARRED)
        .order_by(VIEWS.sum().desc());
    let mut updates = grouped.watch();
    assert!(updates.next().await?.is_empty());
    let empty = home
        .from(TABLE)
        .select((count_rows(), VIEWS.sum(), RATING.max()))
        .first()?;
    assert_eq!(empty, Some((0, None, None)));
    home.insert_many([
        notes::input("a", "Tea")
            .set(VIEWS, 3)
            .set(STARRED, true)
            .set(RATING, Some(2.0)),
        notes::input("b", "Milk").set(VIEWS, 1),
        notes::input("c", "Tea")
            .set(VIEWS, 5)
            .set(STARRED, true)
            .set(RATING, Some(4.0)),
    ])?;
    assert_eq!(
        updates.next().await?,
        [(true, Some(8), Some(3.0)), (false, Some(1), None)]
    );
    assert_eq!(
        home.from(TABLE)
            .order_by(TITLE.asc())
            .select(TITLE)
            .limit(2)
            .all()?,
        ["Milk", "Tea"]
    );
    let summary = home
        .from(TABLE)
        .select((TITLE.count_distinct(), RATING.count(), TITLE.min()))
        .first()?;
    assert_eq!(summary, Some((2, 2, Some("Milk".into()))));
    assert!(home.from(TABLE).select((TITLE, VIEWS.sum())).all().is_err());
    Ok(())
}
