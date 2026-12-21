#[path = "../../../examples/calendar/generated/mofu.rs"]
mod calendar;
use calendar::{DayID, PatternID, SCHEMA, ShiftKind, days, patterns};
use mofu_sync::{Database, DateOnly, Instant, Related, Result, TimeOnly};
use std::time::Duration;

#[tokio::test]
async fn observes_external_writes_to_either_side_of_one_join() -> Result<()> {
    let folder = tempfile::tempdir()?;
    let path = folder.path().join("calendar.sqlite");
    let db = Database::open(&path, SCHEMA, "demo")?;
    let id = PatternID::new("a")?;
    let mut day = days::Row::new(
        DayID::random(),
        "2024-02-29".parse()?,
        Instant::from_millis(123)?,
    );
    day.account = Some("one".into());
    db.insert(days::TABLE, &day)?;
    let query = db
        .from(days::TABLE)
        .order_by(days::DATE.asc())
        .include(days::PATTERN_RELATION);
    let mut stream = query.watch_first();
    assert_eq!(stream.next().await?.unwrap().related, Related::None);
    db.from(days::TABLE)
        .filter(days::ID.eq(day.id))
        .update([days::PATTERN.set(id.clone())])?;
    assert_eq!(
        stream.next().await?.unwrap().related,
        Related::Unavailable(id.clone())
    );
    let mut shift = patterns::Row::new(id.clone(), "morning", "08:00:00".parse()?);
    assert_eq!(shift.kind, ShiftKind::Work);
    shift.account = Some("two".into());
    db.insert(patterns::TABLE, &shift)?;
    assert_eq!(
        query.first()?.unwrap().related,
        Related::Unavailable(id.clone())
    );
    db.from(patterns::TABLE)
        .filter(patterns::ID.eq(id))
        .delete()?;
    // A plain SQLite writer simulates another process without an in-memory notification.
    let other = rusqlite::Connection::open(path)?;
    other.execute(
        "INSERT INTO patterns(id,label,start,account) VALUES('a','morning','08:00:00','one')",
        [],
    )?;
    shift.account = Some("one".into());
    let joined = tokio::time::timeout(Duration::from_secs(3), stream.next())
        .await
        .unwrap()?
        .unwrap();
    assert_eq!(joined.related, Related::Loaded(shift));
    assert_eq!(joined.row.date.components(), [2024, 2, 29]);
    assert_eq!(joined.row.updated_at.as_millis(), 123);
    assert_eq!(query.first()?.unwrap(), joined);
    assert!(DateOnly::new(1900, 2, 29).is_err());
    assert!("24:00:00".parse::<TimeOnly>().is_err());
    assert!(Instant::from_millis(-62_135_596_800_001).is_err());
    assert!(PatternID::new("").is_err());
    Ok(())
}

#[tokio::test]
async fn scoped_stream_tracks_each_dependency_and_uses_one_snapshot() -> Result<()> {
    use calendar::{CoworkerID, MofuScopes, coworkers};
    use std::sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    };
    let folder = tempfile::tempdir()?;
    let path = folder.path().join("calendar.sqlite");
    let db = Database::open(&path, SCHEMA, "demo")?;
    let mine = db.account("one")?;
    let theirs = db.account("two")?;
    let id = PatternID::random();
    let row = patterns::Row::new(id.clone(), "Morning", "07:00:00".parse()?);
    let mut wrong = row.clone();
    wrong.account = Some("two".to_owned());
    assert!(mine.insert(patterns::TABLE, &wrong).is_err());
    let who = coworkers::Row::new(CoworkerID::random(), "Ada");
    let attempts = Arc::new(AtomicUsize::new(0));
    let calls = attempts.clone();
    let mut live = mine.watch(move |db| {
        calls.fetch_add(1, Ordering::Relaxed);
        Ok((
            db.from(patterns::TABLE).count()?,
            db.from(days::TABLE).count()?,
        ))
    });
    assert_eq!(live.next().await?, (0, 0));
    mine.insert(coworkers::TABLE, &who)?;
    // Poll after the unrelated commit and let any resulting refresh complete.
    assert!(
        tokio::time::timeout(Duration::from_millis(100), live.next())
            .await
            .is_err()
    );
    assert_eq!(attempts.load(Ordering::Relaxed), 1);
    let day = days::Row::new(
        DayID::random(),
        DateOnly::new(2028, 2, 29)?,
        Instant::from_millis(0)?,
    );
    mine.atomic(|tx| {
        tx.insert(patterns::TABLE, &row)?;
        tx.insert(days::TABLE, &day)
    })?;
    use futures_util::StreamExt;
    assert_eq!(StreamExt::next(&mut live).await.unwrap()?, (1, 1));
    assert_eq!(theirs.from(patterns::TABLE).count()?, 0);
    let all = mine.from(patterns::TABLE).filter(patterns::ID.eq(id));
    assert!(
        all.update([patterns::ACCOUNT.set(Some("two".to_owned()))])
            .is_err()
    );
    let other = rusqlite::Connection::open(&path)?;
    let pair = mine.fetch(|tx| {
        let first = tx.from(days::TABLE).count()?;
        other.execute("DELETE FROM days", [])?;
        let second = tx.from(days::TABLE).count()?;
        Ok((first, second))
    })?;
    assert_eq!(pair, (1, 1));
    assert_eq!(
        tokio::time::timeout(Duration::from_secs(3), live.next())
            .await
            .unwrap()?,
        (1, 0)
    );
    assert!(
        mine.fetch(|tx| tx
            .from(patterns::TABLE)
            .filter(patterns::ID.eq(row.id.clone()))
            .delete())
            .is_err()
    );
    assert!(db.fetch(|tx| tx.sql("COMMIT", [])).is_err());
    assert_eq!(all.delete()?, 1);
    assert_eq!(live.next().await?, (0, 0));
    Ok(())
}

#[tokio::test]
async fn calendar_round_trip() -> Result<()> {
    use calendar::MofuScopes;
    let Ok(server) = std::env::var("MOFU_CALENDAR") else {
        return Ok(());
    };
    let db = Database::in_memory(SCHEMA, "demo")?;
    let client = mofu_sync::Client::new(db, &server, || async { Ok("local-calendar".into()) })?;
    let account = client.account("demo")?;
    account.sync().await?;
    let query = account.from(days::TABLE).include(days::PATTERN_RELATION);
    let first = query.first()?.unwrap();
    let id = PatternID::new("morning")?;
    assert_eq!(first.related, Related::Unavailable(id.clone()));
    assert_eq!(first.row.updated_at.as_millis(), 123);
    assert_eq!(first.row.date, DateOnly::new(2024, 3, 1)?);
    assert_eq!(first.row.reminder, None);
    let other = client.account("other")?;
    assert!(
        other
            .load_missing(days::PATTERN_RELATION, std::slice::from_ref(&first))
            .await
            .is_err()
    );
    assert_eq!(
        account
            .load_missing(days::PATTERN_RELATION, &[first.clone(), first])
            .await?,
        1
    );
    assert_eq!(
        account
            .load_missing(days::PATTERN_RELATION, &query.all()?)
            .await?,
        0
    );
    let Related::Loaded(shift) = query.first()?.unwrap().related else {
        panic!("missing shift")
    };
    assert_eq!(shift.start, TimeOnly::new(13, 15, 0)?);
    assert_eq!(shift.kind, ShiftKind::Leave);
    account
        .from(patterns::TABLE)
        .filter(patterns::ID.eq(id))
        .update([patterns::LABEL.set("休暇")])?;
    account.sync().await?;
    Ok(())
}

#[test]
fn computed_updates_check_the_result() -> Result<()> {
    use calendar::{RepeatID, repeats};
    let db = SCHEMA.in_memory()?;
    let id = RepeatID::random();
    db.insert_returning(repeats::input(
        id.clone(),
        PatternID::random(),
        "2026-01-01".parse()?,
        2,
    ))?;
    let row = db.from(repeats::TABLE).filter(repeats::ID.eq(id));
    row.update([repeats::INTERVAL_DAYS + -1])?;
    let Err(mofu_sync::Error::Validation(error)) =
        row.update_returning([repeats::INTERVAL_DAYS + -1])
    else {
        panic!("expected exclusiveMinimum")
    };
    assert_eq!(error.issues[0].code, "exclusiveMinimum");
    assert_eq!(error.issues[0].limit, Some(0.0));
    assert_eq!(row.first()?.unwrap().interval_days, 1);
    Ok(())
}

#[tokio::test]
async fn nested_relations_page_parents_and_observe_each_table() -> Result<()> {
    use calendar::{CoworkerID, MofuInserts, MofuScopes, assignments, coworkers};
    let db = Database::open(":memory:", SCHEMA, "demo")?;
    let home = db.account("mine")?;
    let other = db.account("Mine")?;
    let pattern = PatternID::random();
    let day = DayID::random();
    let person = CoworkerID::random();
    home.insert_patterns(pattern.clone(), "Morning", "07:30:00".parse()?)?;
    home.insert_patterns(PatternID::random(), "Evening", "17:00:00".parse()?)?;
    for id in [day.clone(), DayID::random()] {
        let mut row = days::Row::new(id, "2028-01-03".parse()?, Instant::from_millis(123)?);
        row.pattern = Some(pattern.clone());
        home.insert(days::TABLE, &row)?;
    }
    home.insert_assignments(day.clone(), person.clone(), "Lead")?;
    other.insert_assignments(day, person.clone(), "Private")?;
    other.insert_coworkers(person.clone(), "Secret")?;

    let crew = assignments::DAY_RELATION.including(assignments::COWORKER_RELATION);
    let shifts = days::PATTERN_RELATION.including_many(crew);
    let query = home.from(patterns::TABLE).order_by(patterns::LABEL.desc());
    let page = query.clone().limit(1).include_many(shifts.clone());
    let first = page.first()?.unwrap();
    assert_eq!(first.row.id, pattern);
    assert_eq!(first.children.len(), 2);
    let children = first
        .children
        .iter()
        .flat_map(|d| &d.children)
        .collect::<Vec<_>>();
    assert_eq!(children.len(), 1);
    assert_eq!(children[0].row.role, "Lead");
    assert_eq!(children[0].related, Related::Unavailable(person.clone()));
    assert!(
        query
            .clone()
            .limit(1)
            .offset(1)
            .include_many(shifts.clone())
            .first()?
            .unwrap()
            .children
            .is_empty()
    );
    assert!(
        query
            .clone()
            .limit(0)
            .include_many(shifts)
            .first()?
            .is_none()
    );
    let counts = query
        .include_many(days::PATTERN_RELATION)
        .all()?
        .iter()
        .map(|f| f.children.len())
        .collect::<Vec<_>>();
    assert_eq!(counts, [2, 0]);

    let mut changes = page.watch_first();
    assert_eq!(changes.next().await?, Some(first));
    other
        .from(coworkers::TABLE)
        .filter(coworkers::ID.eq(person.clone()))
        .delete()?;
    home.insert_coworkers(person, "Ada")?;
    let updated = tokio::time::timeout(Duration::from_secs(3), changes.next())
        .await
        .unwrap()?
        .unwrap();
    let ada = home.from(coworkers::TABLE).first()?.unwrap();
    assert_eq!(
        updated
            .children
            .iter()
            .flat_map(|d| &d.children)
            .next()
            .unwrap()
            .related,
        Related::Loaded(ada)
    );
    Ok(())
}
