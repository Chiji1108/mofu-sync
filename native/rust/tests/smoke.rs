#[path = "../../../examples/notes/generated/mofu.rs"]
mod generated;
#[path = "../../../examples/notes/clients/notebook.rs"]
mod notebook;
use generated::{NOTEBOOK, SCHEMA, notes};
use mofu_sync::{Database, Element, Error, Result, Scalar};
use std::time::Duration;

#[test]
fn guarded_replica() -> Result<()> {
    use generated::{MofuInserts, MofuScopes, preferences};
    use mofu_sync::{Failure, ReplicaOptions, UploadRejection};
    use std::fs;

    let dir = tempfile::tempdir()?;
    let source = dir.path().join("one.sqlite");
    let copy = dir.path().join("copy.sqlite");
    let marker = dir.path().join("no-backup");
    let identity =
        |db: &Database| db.sql("SELECT client FROM mofu_client", [])?[0].decode::<String>(0);
    let (before, attachment) = {
        let db = Database::open(&source, SCHEMA, "me")?;
        db.notebook("one")?.insert_notes("a", "First")?;
        db.notebook("two")?.insert_notes("b", "Second")?;
        db.insert(preferences::TABLE, &preferences::Row::new(4, "only here"))?;
        (
            identity(&db)?,
            db.notebook("files")?.create_attachment(&[0, 255], "")?,
        )
    };
    fs::copy(&source, &copy)?;
    assert!(matches!(
        Database::open(&copy, SCHEMA, "me"),
        Err(Error::ReplicaChanged)
    ));
    let options = ReplicaOptions {
        marker_file: Some(marker.clone()),
        recover_copy: true,
    };
    assert!(matches!(
        Database::open_with_options(&copy, SCHEMA, "other", options.clone()),
        Err(Error::DifferentAccount)
    ));
    assert!(!marker.exists());
    fs::write(&marker, "invalid")?;
    assert!(matches!(
        Database::open_with_options(&copy, SCHEMA, "me", options.clone()),
        Err(Error::Io(_))
    ));
    assert_eq!(fs::read_to_string(&marker)?, "invalid");
    fs::remove_file(&marker)?;
    let after = {
        let db = Database::open_with_options(&copy, SCHEMA, "me", options.clone())?;
        assert!(db.sql("SELECT seq FROM mofu_outbox", [])?.is_empty());
        assert_eq!(
            db.failures()?
                .into_iter()
                .map(|f| f.failure)
                .collect::<Vec<_>>(),
            [Failure::Unknown, Failure::Unknown]
        );
        assert_eq!(
            db.from(preferences::TABLE).first()?.unwrap().value,
            "only here"
        );
        let files = db.notebook("files")?;
        assert_eq!(
            files.uploads()?[0].rejected,
            Some(UploadRejection::Restored)
        );
        assert_eq!(files.local_attachment(&attachment)?, Some(vec![0, 255]));
        assert!(!db.delivery()?.needs_sync());
        db.notebook("one")?.insert_notes("c", "After recovery")?;
        identity(&db)?
    };
    assert_ne!(before, after);
    fs::copy(
        dir.path().join("one.sqlite.mofu-replica"),
        dir.path().join("copy.sqlite.mofu-replica"),
    )?;
    assert!(matches!(
        Database::from_connection(rusqlite::Connection::open(&copy)?, SCHEMA, "me"),
        Err(Error::ReplicaChanged)
    ));
    let db = Database::open_with_options(&copy, SCHEMA, "me", options)?;
    assert_eq!(identity(&db)?, after);
    assert_eq!(db.sql("SELECT seq FROM mofu_outbox", [])?.len(), 1);
    assert_eq!(
        db.from(notes::TABLE).first()?.unwrap().title,
        "After recovery"
    );
    Ok(())
}

#[test]
fn application_sql_keeps_transaction_boundaries() -> Result<()> {
    let db = Database::in_memory(SCHEMA, "demo")?;
    let insert = "INSERT INTO notes(id,title,notebook) VALUES ('a','raw; value','home')";
    for command in [
        "/* early */ END",
        "COMMIT",
        "ROLLBACK",
        "ATTACH ':memory:' AS other",
        "SAVEPOINT a",
        "PRAGMA query_only=OFF",
    ] {
        assert!(db.sql(command, []).is_err());
        assert!(
            db.atomic(NOTEBOOK, "home", |tx| {
                tx.execute(insert, [])?;
                tx.execute(command, [])
            })
            .is_err()
        );
        assert_eq!(db.from(notes::TABLE).count()?, 0);
        assert!(db.sql("SELECT * FROM mofu_outbox", [])?.is_empty());
    }
    assert!(
        db.transaction(|tx| {
            tx.execute(insert, [])?;
            assert!(
                tx.execute(&insert.replace("INSERT", "INSERT OR ROLLBACK"), [])
                    .is_err()
            );
            tx.execute(insert, [])
        })
        .is_err()
    );
    assert_eq!(db.from(notes::TABLE).count()?, 0);
    assert_eq!(db.sql("PRAGMA table_info(notes)", [])?.len(), 10);
    db.execute(insert, [])?;
    assert_eq!(db.from(notes::TABLE).count()?, 1);
    Ok(())
}

#[tokio::test]
async fn changes_publish_after_commit_only() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let file = tmp.path().join("db.sqlite");
    let db = Database::open(&file, SCHEMA, "demo")?;
    let ready = db
        .from(notes::TABLE)
        .filter(notes::STARRED.eq(true).and(notes::TITLE.like("t%")));
    let mut live = ready.clone().order_by(notes::TITLE.asc()).watch();
    assert_eq!(live.next().await?, vec![]);
    let mut n = notes::Row::new("a", "two");
    n.tags = vec![Element::Text("aa".into()), Element::Integer(2)];
    n.attributes.insert("flag".into(), Scalar::Boolean(true));
    n.preview = Some(vec![0, 255]);
    n.notebook = Some("one".into());
    n.starred = true;
    let mut m = notes::Row::new("b", "three");
    m.starred = true;
    db.transaction(|tx| {
        tx.insert(notes::TABLE, &n)?;
        tx.insert(notes::TABLE, &m)
    })?;
    assert_eq!(live.next().await?, vec![m, n]);
    assert_eq!(ready.count()?, 2);
    for route in [
        "http://service.test",
        "https://user@service.test",
        "https://app.test/sync?who",
        "https://app.test/#who",
    ] {
        assert!(
            mofu_sync::Client::new(db.clone(), route, || async { Ok("unused".to_string()) })
                .is_err()
        );
    }
    for invalid in ["", ".", "..", "a\0b"] {
        assert!(
            db.atomic::<()>(NOTEBOOK, invalid, |_| panic!("invalid actor"))
                .is_err()
        );
    }
    let failed: Result<()> = db.atomic(NOTEBOOK, "one", |_| {
        ready.delete()?;
        Err(Error::Value("undo".into()))
    });
    assert!(failed.is_err());
    ready.update([notes::VIEWS + 1, notes::DRAFT.set(Some("private".into()))])?;
    let changed = tokio::time::timeout(Duration::from_secs(1), live.next())
        .await
        .unwrap()?;
    assert_eq!(changed.len(), 2);
    assert_eq!(changed[0].views, 1);
    assert_eq!(db.sql("SELECT * FROM mofu_outbox", [])?.len(), 2);
    assert!(matches!(
        Database::open(&file, SCHEMA, "another"),
        Err(Error::DifferentAccount)
    ));
    let reopened = Database::open(file, SCHEMA, "demo")?;
    assert_eq!(
        reopened
            .from(notes::TABLE)
            .filter(notes::ID.eq("a"))
            .first()?
            .unwrap()
            .views,
        1
    );
    Ok(())
}

#[tokio::test]
async fn http_only() -> Result<()> {
    let Ok(server) = std::env::var("MOFU_TEST_SERVER") else {
        return Ok(());
    };
    use generated::{comments, reactions};
    use mofu_sync::{Client, Failure, SqlValue};
    let space = format!("東京 / {}", uuid::Uuid::new_v4());
    let create = || -> Result<_> {
        let db = Database::in_memory(SCHEMA, "demo")?;
        let client = Client::new(db.clone(), &server, || async {
            Ok(std::env::var("MOFU_TEST_TOKEN").unwrap_or_else(|_| "local-test".into()))
        })?;
        let actor = client.actor(NOTEBOOK, &space)?;
        Ok((db, actor))
    };
    let (a, first) = create()?;
    let (b, second) = create()?;
    let mut row = notes::Row::new("one", "hello");
    row.starred = true;
    row.preview = Some(vec![0, 1, 255]);
    row.notebook = Some(space.clone());
    row.tags = vec![Element::Integer(1), Element::Text("two".into())];
    row.draft = Some("secret".into());
    a.insert(notes::TABLE, &row)?;
    let denied = Client::new(a.clone(), &server, || async { Ok("invalid".into()) })?
        .actor(NOTEBOOK, &space)?;
    assert!(matches!(denied.sync().await, Err(Error::NotSignedIn)));
    assert_eq!(first.pending()?.count, 1);
    assert!(matches!(
        first.remove_from_device(false).await,
        Err(Error::Pending { writes: 1, .. })
    ));
    first.sync().await?;
    second.sync().await?;
    row.draft = None;
    assert_eq!(b.from(notes::TABLE).first()?, Some(row));
    let changes = b.from(notes::TABLE).filter(notes::ID.eq("one"));
    let local = a.from(notes::TABLE).filter(notes::ID.eq("one"));
    changes.update([
        notes::VIEWS + 3,
        notes::PREVIEW.set(None),
        notes::ATTRIBUTES.set([("x".to_string(), Scalar::Boolean(true))]),
    ])?;
    local.update([
        notes::VIEWS + 4,
        notes::TAGS.set(vec![]),
        notes::ATTRIBUTES.set([("y".to_string(), Scalar::Null)]),
    ])?;
    first.sync().await?;
    second.sync().await?;
    first.sync().await?;
    let held = local.first()?.unwrap();
    assert_eq!(held.views, 7);
    assert_eq!(held.tags, vec![]);
    assert_eq!(held.attributes.len(), 2);
    assert_eq!(held.preview, None);
    assert_eq!(held.draft.as_deref(), Some("secret"));
    a.atomic(NOTEBOOK, &space, |tx| {
        local.update([notes::TITLE.set("")])?;
        let mut other = notes::Row::new("other", "no");
        other.notebook = Some(space.clone());
        tx.insert(notes::TABLE, &other)
    })?;
    first.sync().await?;
    assert_eq!(a.failures()?.len(), 2);
    assert_eq!(a.failures()?[0].failure, Failure::Rejected);
    assert_eq!(local.first()?.unwrap().title, "hello");
    for i in 0..52 {
        let mut comment = comments::Row::new(i.to_string(), "topic", "hello");
        comment.notebook = Some(space.clone());
        a.insert(comments::TABLE, &comment)?;
    }
    let mut child = reactions::Row::new("0", "me", "cat");
    child.notebook = Some(space.clone());
    a.insert(reactions::TABLE, &child)?;
    first.sync().await?;
    let topic = second.partition(comments::TABLE, "topic".to_string())?;
    use generated::MofuScopes;
    use mofu_sync::Coverage;
    let comments = b.notebook(&space)?.from(comments::TABLE);
    let mut pages = comments.watch_page(50, "topic".to_string());
    assert_eq!(pages.next().await?.coverage(), Coverage::NotLoaded);
    topic.load_newest().await?;
    let newest = pages.next().await?;
    assert_eq!(newest.coverage(), Coverage::Partial);
    assert!(!newest.has_more_local);
    assert_eq!(newest.rows[0].id, "51");
    assert!(comments.page(10, "topic".to_string())?.has_more_local);
    assert!(comments.page(10, "other".to_string())?.rows.is_empty());
    assert_eq!(b.from(comments::TABLE).count()?, 50);
    second
        .load_rows(comments::TABLE, vec![vec![SqlValue::Text("0".into())]])
        .await?;
    assert_eq!(b.from(reactions::TABLE).first()?, Some(child));
    topic.load_older(None).await?;
    let complete = comments.page(50, "topic".to_string())?;
    assert_eq!(complete.coverage(), Coverage::Complete);
    assert!(complete.has_more_local);
    assert_eq!(b.from(comments::TABLE).count()?, 52);
    use generated::MofuInserts;
    b.notebook(&space)?
        .insert_comments("unsent", "topic", "offline")?;
    assert_eq!(comments.page(50, "topic".to_owned())?.rows[0].id, "unsent");
    second.sync().await?;
    second.remove_from_device(false).await?;
    assert_eq!(b.from(notes::TABLE).count()?, 0);
    second.sync().await?;
    assert_eq!(b.from(notes::TABLE).count()?, 1);
    Ok(())
}

#[tokio::test]
async fn local_constraint_stops_sync_until_repaired() -> Result<()> {
    use generated::{MofuInserts, MofuScopes};
    use mofu_sync::Status;
    let Ok(server) = std::env::var("MOFU_TEST_SERVER") else {
        return Ok(());
    };
    let space = uuid::Uuid::new_v4().to_string();
    let create = || -> Result<_> {
        let db = Database::in_memory(SCHEMA, "demo")?;
        let client = mofu_sync::Client::new(db.clone(), &server, || async {
            Ok(std::env::var("MOFU_TEST_TOKEN").unwrap_or_else(|_| "local-test".into()))
        })?;
        Ok((db, client.actor(NOTEBOOK, &space)?))
    };
    let (a, first) = create()?;
    let (b, second) = create()?;
    a.notebook(&space)?.insert_notes("remote", "Tea")?;
    first.sync().await?;
    b.execute("CREATE UNIQUE INDEX one_title ON notes(title)", [])?;
    b.execute(
        "INSERT INTO notes(id,title,draft) VALUES('local','Tea','private')",
        [],
    )?;
    let stopped = tokio::time::timeout(Duration::from_secs(10), second.hold(Duration::from_secs(300)))
        .await
        .expect("a constraint violation must stop background sync");
    assert!(matches!(stopped, Err(Error::LocalConflict)));
    assert_eq!(*second.status().borrow(), Status::LocalConflict);
    assert_eq!(b.from(notes::TABLE).count()?, 1);
    assert_eq!(b.from(notes::TABLE).first()?.unwrap().draft.as_deref(), Some("private"));
    b.execute("UPDATE notes SET title='Coffee' WHERE id='local'", [])?;
    second.sync().await?;
    assert_eq!(b.from(notes::TABLE).count()?, 2);
    assert_eq!(*second.status().borrow(), Status::Synced);
    Ok(())
}

#[cfg(feature = "realtime")]
#[tokio::test]
async fn realtime() -> Result<()> {
    let Ok(server) = std::env::var("MOFU_TEST_SERVER") else {
        return Ok(());
    };
    let space = uuid::Uuid::new_v4().to_string();
    let create = || -> Result<_> {
        let db = Database::in_memory(SCHEMA, "demo")?;
        let client = mofu_sync::Client::new(db.clone(), &server, || async {
            Ok(std::env::var("MOFU_TEST_TOKEN").unwrap_or_else(|_| "local-test".into()))
        })?;
        Ok((db, client.actor(NOTEBOOK, &space)?))
    };
    let (a, first) = create()?;
    let (b, second) = create()?;
    let watch = first.hold_realtime(Duration::from_secs(300));
    let work = async {
        let mut changes = a.from(notes::TABLE).watch();
        for i in 1..=2 {
            let mut row = notes::Row::new(i.to_string(), "new");
            row.notebook = Some(space.clone());
            b.insert(notes::TABLE, &row)?;
            second.sync().await?;
            while changes.next().await?.len() < i {}
        }
        a.from(notes::TABLE)
            .filter(notes::ID.eq("1"))
            .update([notes::VIEWS + 1])?;
        while first.pending()?.count > 0 {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        Ok(())
    };
    tokio::select! {
        result=watch=>result,
        result=tokio::time::timeout(Duration::from_secs(10),work)=>result.expect("notification test timed out")
    }
}

#[tokio::test]
async fn invalidation_releases_a_blocked_issuer_and_all_waiters() -> Result<()> {
    use std::sync::atomic::{AtomicBool, Ordering};
    let first = AtomicBool::new(true);
    let token =
        mofu_sync::SyncToken::new("https://example.invalid/credential", "demo", move || {
            let block = first.swap(false, Ordering::SeqCst);
            async move {
                if block {
                    std::future::pending::<()>().await;
                }
                Ok(String::new())
            }
        })?;
    let mut active = Box::pin(token.value());
    let mut queued = Box::pin(token.value());
    assert!(futures_util::poll!(&mut active).is_pending());
    assert!(futures_util::poll!(&mut queued).is_pending());
    tokio::time::timeout(Duration::from_secs(2), async {
        token.invalidate().await;
        assert!(matches!(active.await, Err(Error::NotSignedIn)));
        assert!(matches!(queued.await, Err(Error::NotSignedIn)));
        assert!(matches!(token.value().await, Err(Error::NotSignedIn)));
    })
    .await
    .expect("invalidation must not wait for login");
    Ok(())
}

#[tokio::test]
async fn session_renewal() -> Result<()> {
    use mofu_sync::{Client, SyncToken};
    use std::sync::{
        Arc,
        atomic::{AtomicU32, Ordering::SeqCst},
    };
    let Ok(base) = std::env::var("MOFU_TEST_SERVER") else {
        return Ok(());
    };
    if !base.starts_with("http://127.0.0.1:") {
        return Ok(());
    }
    let base = base.trim_end_matches("/sync");
    let endpoint = format!("{base}/credential");
    let reads = Arc::new(AtomicU32::new(0));
    let count = reads.clone();
    let token = SyncToken::new(&endpoint, "demo", move || {
        count.fetch_add(1, SeqCst);
        async { Ok("local-login".into()) }
    })?;
    let db = Database::in_memory(SCHEMA, "demo")?;
    let client = Client::new(db, &format!("{base}/protected"), token.provider())?;
    let a = client.actor(NOTEBOOK, &uuid::Uuid::new_v4().to_string())?;
    let b = client.actor(NOTEBOOK, &uuid::Uuid::new_v4().to_string())?;
    tokio::try_join!(a.sync(), b.sync())?;
    assert_eq!(reads.load(SeqCst), 1);
    tokio::time::sleep(Duration::from_secs(4)).await;
    a.sync().await?;
    assert_eq!(reads.load(SeqCst), 2);
    token.invalidate().await;
    b.sync().await?;
    assert_eq!(reads.load(SeqCst), 3);
    for (user, login) in [("other", "local-login"), ("demo", "ended")] {
        let wrong = SyncToken::new(&endpoint, user, move || async move { Ok(login.into()) })?;
        assert!(matches!(wrong.value().await, Err(Error::NotSignedIn)));
    }
    Ok(())
}

#[tokio::test]
async fn record_delivery() -> Result<()> {
    use generated::MofuScopes;
    let Ok(server) = std::env::var("MOFU_TEST_SERVER") else {
        return Ok(());
    };
    let db = Database::in_memory(SCHEMA, "demo")?;
    let client = mofu_sync::Client::new(db.clone(), &server, || async {
        Ok(std::env::var("MOFU_TEST_TOKEN").unwrap_or_else(|_| "local-test".into()))
    })?;
    let own = client.notebook(&mofu_sync::new_id())?;
    let mut live = own.watch_status(notes::TABLE, notes::key("one"));
    assert_eq!(live.next().await?.pending, 0);
    own.insert(notes::TABLE, &notes::Row::new("one", ""))?;
    assert_eq!(live.next().await?.pending, 1);
    own.sync().await?;
    let wrong = live.next().await?.failures.remove(0);
    assert_eq!(wrong.reason.as_deref(), Some("Give this note a title"));
    assert!(
        own.status(notes::TABLE, &notes::key("missing"))?
            .failures
            .is_empty()
    );
    assert!(db.notebook("other")?.resolve(&wrong, |_| Ok(())).is_err());
    assert!(
        own.resolve(&wrong, |_| Err(Error::Value("undo".into())))
            .is_err()
    );
    assert!(own.resolve(&wrong, |tx| {
        tx.insert(notes::TABLE, &notes::Row::new("one", "Corrected"))
    })?);
    assert!(!own.resolve(&wrong, |_| panic!("duplicate"))?);
    assert_eq!(live.next().await?.pending, 1);
    own.sync().await?;
    assert!(live.next().await?.is_confirmed());
    Ok(())
}

#[tokio::test]
async fn rejected_upload_is_local_and_recoverable() -> Result<()> {
    use generated::MofuScopes;
    use mofu_sync::{Client, UploadRejection};
    let Ok(server) = std::env::var("MOFU_TEST_SERVER") else {
        return Ok(());
    };
    let db = Database::in_memory(SCHEMA, "demo")?;
    let client = Client::new(db.clone(), &server, || async {
        Ok(std::env::var("MOFU_TEST_TOKEN").unwrap_or_else(|_| "local-test".into()))
    })?;
    let scope = client.notebook(&uuid::Uuid::new_v4().to_string())?;
    let actor = scope.actor()?;
    let rollback: Result<()> = scope.transaction(|tx| {
        tx.create_attachment(&[1], "")?;
        Err(Error::Value("rollback".into()))
    });
    assert!(rollback.is_err());
    let mut progress = scope.watch_uploads();
    assert!(progress.next().await?.is_empty());
    let file = scope.create_attachment(&[0, 255, 3], "")?;
    assert_eq!(progress.next().await?[0].sent, 0);
    assert!(!scope.evict_attachment(&file, false)?);
    assert_eq!(scope.delivery()?.uploads(), 1);
    assert!(db.notebook("other")?.local_attachment(&file)?.is_none());
    assert!(matches!(
        scope.local_attachment_with_limit(&file, 2),
        Err(Error::AttachmentExceedsLimit)
    ));
    assert!(matches!(
        actor.remove_from_device(false).await,
        Err(Error::Pending { uploads: 1, .. })
    ));
    actor.wait_for_pending_writes().await?;
    assert_eq!(
        progress.next().await?[0].rejected,
        Some(UploadRejection::TooLarge)
    );
    assert_eq!(scope.delivery()?.rejected_uploads(), 1);
    assert!(!scope.delivery()?.needs_sync());
    assert_eq!(scope.local_attachment(&file)?, Some(vec![0, 255, 3]));
    assert!(scope.evict_attachment(&file, false)?);
    assert!(progress.next().await?.is_empty());
    actor.remove_from_device(false).await?;
    assert!(db.sql("SELECT * FROM mofu_file_chunks", [])?.is_empty());
    Ok(())
}

#[tokio::test]
async fn shared_page_recovers_after_offline_open() -> Result<()> {
    use generated::{MofuInserts, MofuScopes, comments};
    use mofu_sync::Client;
    use std::sync::{
        Arc,
        atomic::{AtomicUsize, Ordering::SeqCst},
    };
    use tokio::time::{sleep, timeout};
    let Ok(server) = std::env::var("MOFU_TEST_SERVER") else {
        return Ok(());
    };
    let id = uuid::Uuid::new_v4().to_string();
    let token = || std::env::var("MOFU_TEST_TOKEN").unwrap_or_else(|_| "local-test".into());
    let sender = Client::new(
        Database::in_memory(SCHEMA, "demo")?,
        &server,
        move || async move { Ok(token()) },
    )?
    .notebook(&id)?;
    sender.insert_comments("message", "thread", "offline")?;
    sender.sync().await?;

    let calls = Arc::new(AtomicUsize::new(0));
    let attempts = calls.clone();
    let folder = tempfile::tempdir()?;
    let path = folder.path().join("shared.sqlite");
    let db = Database::open(&path, SCHEMA, "demo")?;
    let home = Client::new(db, &server, move || {
        let first = attempts.fetch_add(1, SeqCst) == 0;
        async move {
            if first {
                Err(Error::Protocol("offline".into()))
            } else {
                Ok(token())
            }
        }
    })?
    .notebook(&id)?;
    let thread = home.partition(comments::TABLE, "thread".to_owned())?;
    let listen = || {
        let thread = thread.clone();
        tokio::spawn(async move { thread.hold(Duration::from_secs(300)).await })
    };
    let one = listen();
    let mut updates = home.from(comments::TABLE).watch();
    timeout(Duration::from_secs(10), async {
        while updates.next().await?.is_empty() {}
        Ok::<_, Error>(())
    })
    .await
    .unwrap()?;
    let before = calls.load(SeqCst);
    assert!(before >= 3);
    let two = listen();
    sleep(Duration::from_millis(200)).await;
    assert_eq!(calls.load(SeqCst), before);
    one.abort();
    assert!(one.await.unwrap_err().is_cancelled());

    // A raw SQLite writer in a different connection must wake the hold.
    let external = rusqlite::Connection::open(&path)?;
    external.execute(
        "INSERT INTO notes (id, title, notebook) VALUES ('a', 'still live', ?)",
        [&id],
    )?;
    timeout(Duration::from_secs(10), async {
        while home.actor()?.pending()?.count > 0 {
            sleep(Duration::from_millis(20)).await;
        }
        Ok::<_, Error>(())
    })
    .await
    .unwrap()?;
    two.abort();
    assert!(two.await.unwrap_err().is_cancelled());
    sender.sync().await?;
    assert_eq!(
        sender.from(notes::TABLE).first()?.unwrap().title,
        "still live"
    );
    let stopped = calls.load(SeqCst);
    home.insert_notes("b", "queue for later")?;
    sleep(Duration::from_millis(200)).await;
    assert_eq!(calls.load(SeqCst), stopped);
    assert_eq!(home.actor()?.pending()?.count, 1);
    Ok(())
}

#[tokio::test]
async fn flush_without_opening_screens() -> Result<()> {
    use generated::{MofuInserts, MofuScopes};
    use std::sync::atomic::{AtomicBool, Ordering::SeqCst};
    let Ok(server) = std::env::var("MOFU_TEST_SERVER") else {
        return Ok(());
    };
    let db = Database::in_memory(SCHEMA, "demo")?;
    let a = db.notebook(&format!("a/東京/{}", uuid::Uuid::new_v4()))?;
    let b = db.notebook(&format!("b/{}", uuid::Uuid::new_v4()))?;
    let mut delivery = db.watch_delivery();
    assert!(delivery.next().await?.actors.is_empty());
    a.insert_notes("a", "Share")?;
    b.insert_notes("b", "")?;
    let summary = delivery.next().await?;
    assert_eq!(summary.writes(), 2);
    assert_eq!(summary.actors[0].id, a.id());
    assert_eq!(b.delivery()?.writes(), 1);
    let first = AtomicBool::new(true);
    let client = mofu_sync::Client::new(db.clone(), &server, move || {
        let expired = first.swap(false, SeqCst);
        async move {
            if expired {
                Err(Error::NotSignedIn)
            } else {
                Ok(std::env::var("MOFU_TEST_TOKEN").unwrap_or_else(|_| "local-test".into()))
            }
        }
    })?;
    let results = client.sync_pending().await?;
    assert_eq!(results.len(), 2);
    assert!(matches!(results[0].result, Err(Error::NotSignedIn)));
    assert!(results[1].result.is_ok());
    assert!(a.delivery()?.needs_sync());
    assert_eq!(b.delivery()?.failures(), 1);
    assert_eq!(client.sync_pending().await?[0].actor.id, a.id());
    assert!(client.sync_pending().await?.is_empty());
    assert!(!db.delivery()?.needs_sync());
    assert_eq!(db.delivery()?.failures(), 1);
    Ok(())
}

#[tokio::test]
async fn a_view_tracks_base_tables_and_the_schema() -> Result<()> {
    use std::sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    };
    let folder = tempfile::tempdir()?;
    let db = Database::open(folder.path().join("labels.sqlite"), SCHEMA, "demo")?;
    db.execute("CREATE VIEW labels AS SELECT title AS label FROM notes", [])?;
    let reads = Arc::new(AtomicUsize::new(0));
    let counter = reads.clone();
    let mut stream = db.watch(move |tx| {
        counter.fetch_add(1, Ordering::Relaxed);
        tx.sql("SELECT label FROM labels ORDER BY label", [])?
            .into_iter()
            .map(|row| row.decode::<String>(0))
            .collect::<Result<Vec<_>>>()
    });
    assert!(stream.next().await?.is_empty());
    db.execute("INSERT INTO preferences(id,value) VALUES(1,'blue')", [])?;
    assert!(
        tokio::time::timeout(Duration::from_millis(100), stream.next())
            .await
            .is_err()
    );
    assert_eq!(reads.load(Ordering::Relaxed), 1);
    db.insert(notes::TABLE, &notes::Row::new("1", "Coffee"))?;
    assert_eq!(
        tokio::time::timeout(Duration::from_secs(3), stream.next())
            .await
            .unwrap()?,
        ["Coffee"]
    );
    let mut counts = db.watch(|tx| tx.sql("SELECT count(*) FROM labels", [])?[0].decode::<i64>(0));
    assert_eq!(counts.next().await?, 1);
    db.execute("INSERT INTO preferences(id,value) VALUES(2,'green')", [])?;
    db.transaction(|tx| {
        tx.execute("DROP VIEW labels", [])?;
        tx.execute(
            "CREATE VIEW labels AS SELECT value AS label FROM preferences",
            [],
        )?;
        Ok(())
    })?;
    assert_eq!(
        tokio::time::timeout(Duration::from_secs(3), counts.next())
            .await
            .unwrap()?,
        2
    );
    assert_eq!(
        tokio::time::timeout(Duration::from_secs(3), stream.next())
            .await
            .unwrap()?,
        ["blue", "green"]
    );
    assert_eq!(reads.load(Ordering::Relaxed), 3);
    Ok(())
}

#[test]
fn typed_inputs_keep_omitted_columns_and_return_local_changes() -> Result<()> {
    use generated::{MofuScopes, preferences};

    let db = SCHEMA.in_memory()?;
    let home = db.notebook("home")?;
    let other = db.notebook("other")?;
    let original = home.insert_returning(
        notes::input("one", "Coffee")
            .set(notes::VIEWS, 3)
            .set(notes::DRAFT, Some("private".into())),
    )?;
    assert_eq!(db.find(notes::key("one"))?, Some(original));
    assert!(other.find(notes::key("one"))?.is_none());
    let saved = home.upsert(notes::input("one", "Tea"))?;
    assert_eq!(saved.views, 3);
    assert_eq!(saved.draft.as_deref(), Some("private"));
    assert_eq!(saved, home.upsert(notes::input("one", "Tea"))?);
    let query = home.from(notes::TABLE).filter(notes::ID.eq("one"));
    assert!(query.update_returning([notes::VIEWS + 0])?.is_empty());
    assert_eq!(query.update_returning([notes::VIEWS + 2])?[0].views, 5);
    let cleared = home.upsert(notes::input("one", "Tea").set(notes::DRAFT, None))?;
    assert_eq!(cleared.draft, None);
    assert_eq!(cleared.views, 5);
    assert!(other.upsert(notes::input("one", "Unsafe")).is_err());
    assert_eq!(home.find(notes::key("one"))?, Some(cleared.clone()));
    assert_eq!(query.delete_returning()?, vec![cleared]);
    assert!(home.find(notes::key("one"))?.is_none());

    let local = db.upsert(preferences::input("dark"))?;
    assert_eq!(db.find(preferences::key(1))?, Some(local));
    let update = "UPDATE preferences SET value=? RETURNING id,value";
    let change = db.returning(update, ["light"])?;
    assert_eq!(change[0].decode::<String>(1)?, "light");
    assert!(db.fetch(|db| db.returning(update, ["bad"])).is_err());
    Ok(())
}

#[test]
fn bulk_rollback_and_result_order() -> Result<()> {
    use generated::MofuScopes;

    let db = SCHEMA.in_memory()?;
    let home = db.notebook("home")?;
    let a = notes::input("z", "Coffee");
    let b = notes::input("a", "Tea").set(notes::DRAFT, Some("private".into()));
    assert!(home.insert_many([a.clone(), b.clone(), a.clone()]).is_err());
    assert_eq!(home.from(notes::TABLE).count()?, 0);
    assert!(db.sql("SELECT 1 FROM mofu_outbox", [])?.is_empty());
    let rows = home.insert_many([a.clone(), b.clone()])?;
    assert_eq!(rows[0].id, "z");
    assert_eq!(rows[1].id, "a");
    let saved = home.atomic(|tx| tx.upsert_many([b, a, notes::input("a", "Chai")]))?;
    assert_eq!(
        saved.iter().map(|r| r.title.as_str()).collect::<Vec<_>>(),
        ["Tea", "Coffee", "Chai"]
    );
    assert_eq!(saved[2].draft.as_deref(), Some("private"));
    assert_eq!(db.sql("SELECT 1 FROM mofu_outbox", [])?.len(), 3);
    Ok(())
}

#[test]
fn form_validation_checks_unicode_and_omitted_fields() -> Result<()> {
    use generated::{MofuScopes, preferences};
    let first = preferences::input("🍵".repeat(50));
    let too_long = preferences::input("🍵".repeat(49) + "e\u{0301}");
    first.validate()?;
    let Err(Error::Validation(error)) = too_long.validate() else {
        panic!("expected maxLength");
    };
    let issue = &error.issues[0];
    assert_eq!(
        (issue.table, issue.field, issue.code, issue.limit),
        ("preferences", "value", "maxLength", Some(50.0))
    );
    assert!(
        mofu_sync::Input::new(preferences::TABLE)
            .validate()
            .is_err()
    );
    assert!(preferences::input("\0").validate().is_err());
    assert!(
        preferences::TABLE
            .validate(&preferences::Row::new(1, ""))
            .is_err()
    );
    notes::input("n", "Tea")
        .set(notes::RATING, None)
        .validate()?;
    let db = SCHEMA.in_memory()?;
    assert!(matches!(
        db.upsert_many([first, too_long]),
        Err(Error::Validation(_))
    ));
    assert_eq!(db.from(preferences::TABLE).count()?, 0);
    let home = db.notebook("home")?;
    let row = home.insert_returning(notes::input("n", "Tea").set(notes::RATING, Some(5.0)))?;
    assert!(matches!(
        home.from(notes::TABLE)
            .filter(notes::ID.eq("n"))
            .update([notes::RATING.set(Some(5.1))]),
        Err(Error::Validation(_))
    ));
    assert_eq!(home.find(notes::key("n"))?, Some(row));
    let mut bad = notes::Row::new("bad", "Coffee");
    bad.rating = Some(f64::NAN);
    assert!(matches!(
        notes::TABLE.validate(&bad),
        Err(Error::Validation(_))
    ));
    bad.rating = Some(-1.0);
    assert!(matches!(
        home.insert(notes::TABLE, &bad),
        Err(Error::Validation(_))
    ));
    Ok(())
}

#[test]
fn pages_use_exact_partition_ids_on_legacy_columns() -> Result<()> {
    use generated::{MofuScopes, comments};
    let db = SCHEMA.in_memory()?;
    db.execute(
        "CREATE TEMP TABLE comments(id TEXT, note TEXT COLLATE NOCASE, body TEXT, notebook TEXT)",
        [],
    )?;
    db.execute(
        "INSERT INTO comments VALUES('1','Room','Upper','home'),('2','room','Lower','home')",
        [],
    )?;
    let page = db
        .notebook("home")?
        .from(comments::TABLE)
        .page(1, "room".to_owned())?;
    assert_eq!(page.rows[0].body, "Lower");
    assert!(!page.has_more_local);
    Ok(())
}

#[tokio::test]
async fn full_text_search_reopens_and_tracks_external_changes() -> Result<()> {
    use generated::{MofuInserts, MofuScopes};
    let dir = tempfile::tempdir()?;
    let file = dir.path().join("search.db");
    let writer = SCHEMA.open(&file)?;
    let home = writer.notebook("home")?;
    home.insert_notes("one", "東京駅前")?;
    writer.notebook("work")?.insert_notes("other", "東京駅")?;
    home.from(notes::TABLE)
        .filter(notes::ID.eq("one".to_string()))
        .update([notes::DRAFT.set(Some("🦊A".into()))])?;
    let reader = SCHEMA.open(&file)?;
    let mine = reader.notebook("home")?;
    let mut stream = mine
        .from(notes::TABLE)
        .filter(notes::search("東京駅"))
        .watch();
    tokio::time::timeout(Duration::from_secs(10), async {
        let original = stream.next().await?;
        assert_eq!(original.len(), 1);
        assert_eq!(original[0].id, "one");
        for term in ["東", "東京", "🦊a"] {
            assert_eq!(
                mine.from(notes::TABLE)
                    .filter(notes::search(term))
                    .count()?,
                1
            );
        }
        for term in ["", "東京駅\" OR \"", "\0"] {
            assert_eq!(
                mine.from(notes::TABLE)
                    .filter(notes::search(term))
                    .count()?,
                0
            );
        }
        let row = home
            .from(notes::TABLE)
            .filter(notes::ID.eq("one".to_string()));
        row.update([notes::TITLE.set("Tea".to_string())])?;
        assert!(stream.next().await?.is_empty());
        writer.execute("UPDATE notes SET draft='東京駅' WHERE id='one'", [])?;
        assert_eq!(stream.next().await?[0].title, "Tea");
        row.delete()?;
        assert!(stream.next().await?.is_empty());
        Ok(())
    })
    .await
    .unwrap()
}

#[test]
fn trace_only_a_single_read_request() -> Result<()> {
    use generated::{MofuInserts, MofuScopes, queries};
    let db = SCHEMA.in_memory()?;
    let home = db.notebook("sensitive-id")?;
    home.insert_notes("one", "Private memo")?;
    home.insert_comments("reply", "one", "Hello")?;
    db.notebook("work")?.insert_notes("two", "Private memo")?;
    let trace = home.profile(|snapshot| {
        let matching = snapshot
            .from(notes::TABLE)
            .filter(notes::TITLE.eq("Private memo".to_owned()))
            .all()?;
        let n = snapshot
            .from(notes::TABLE)
            .filter(notes::search("Private"))
            .count()?;
        let stats = queries::note_stats(snapshot, 0, 5).all()?;
        let raw = snapshot.database().sql("SELECT length(?)", ["hidden"])?;
        Ok((matching.len(), n, stats.len(), raw.len()))
    })?;
    assert_eq!(trace.value, (1, 1, 1, 1));
    assert_eq!(
        trace
            .statements
            .iter()
            .map(|s| s.parameter_count)
            .collect::<Vec<_>>(),
        [2, 2, 4, 1]
    );
    assert!(
        trace
            .statements
            .iter()
            .all(|s| s.row_count == 1 && !s.plan.is_empty())
    );
    assert!(
        trace.statements[0]
            .plan
            .iter()
            .any(|s| s.detail.contains("notes_by_title"))
    );
    assert!(!format!("{:?}", trace.statements).contains("sensitive-id"));
    assert!(!format!("{:?}", trace.statements).contains("Private"));
    assert!(db.profile(|s| s.execute("DELETE FROM notes", [])).is_err());
    let after = db.profile(|s| s.from(notes::TABLE).count())?;
    assert_eq!(after.value, 2);
    assert_eq!(after.statements.len(), 1);
    Ok(())
}

#[tokio::test]
async fn retry_transient_http_and_recover_committed_receipt() -> Result<()> {
    use generated::MofuScopes;
    use mofu_sync::Client;
    use std::sync::{
        Arc,
        atomic::{AtomicUsize, Ordering::SeqCst},
    };
    let Ok(server) = std::env::var("MOFU_RETRY_SERVER") else {
        return Ok(());
    };
    let id = uuid::Uuid::new_v4().to_string();
    let db = Database::in_memory(SCHEMA, "demo")?;
    let calls = Arc::new(AtomicUsize::new(0));
    let attempts = calls.clone();
    let home = Client::new(db.clone(), &server, move || {
        let lose = attempts.fetch_add(1, SeqCst) == 1;
        async move { Ok(if lose { "lose-reply" } else { "local-test" }.into()) }
    })?
    .notebook(&id)?;
    let mut row = notes::Row::new("one", "Offline");
    row.notebook = Some(id.clone());
    row.views = 2;
    db.insert(notes::TABLE, &row)?;
    home.sync().await?;
    assert!(calls.load(SeqCst) >= 3);
    assert_eq!(home.actor()?.pending()?.count, 0);
    assert!(db.failures()?.is_empty());
    let copy = Client::new(Database::in_memory(SCHEMA, "demo")?, &server, || async {
        Ok("local-test".into())
    })?
    .notebook(&id)?;
    copy.sync().await?;
    assert_eq!(copy.from(notes::TABLE).first()?.unwrap().views, 2);

    for (token, retries, expected) in [
        ("transient", 0, 1),
        ("transient", 1, 2),
        ("wait", 2, 1),
        ("denied", 2, 1),
    ] {
        calls.store(0, SeqCst);
        let attempts = calls.clone();
        let home = Client::new(db.clone(), &server, move || {
            attempts.fetch_add(1, SeqCst);
            async move { Ok(token.into()) }
        })?
        .notebook(&id)?;
        let failure = home.sync_with_retries(retries).await.unwrap_err();
        assert_eq!(calls.load(SeqCst), expected);
        match (token, failure) {
            (
                "transient",
                Error::HttpStatus {
                    status: 500,
                    request_id,
                    retry_after: None,
                },
            ) => assert_eq!(request_id.as_deref(), Some("0123456789abcdef-NRT")),
            (
                "wait",
                Error::HttpStatus {
                    status: 503,
                    request_id: None,
                    retry_after,
                },
            ) => assert_eq!(retry_after.as_deref(), Some("120")),
            ("denied", Error::NotSignedIn) => {}
            result => panic!("unexpected outcome: {result:?}"),
        }
    }
    Ok(())
}

#[tokio::test]
async fn retry_held_actor_after_server_delay() -> Result<()> {
    use generated::{MofuInserts, MofuScopes};
    use mofu_sync::Client;
    use std::sync::atomic::{AtomicBool, Ordering::SeqCst};
    let Ok(server) = std::env::var("MOFU_RETRY_SERVER") else {
        return Ok(());
    };
    let first = AtomicBool::new(true);
    let home = Client::new(Database::in_memory(SCHEMA, "demo")?, &server, move || {
        let wait = first.swap(false, SeqCst);
        async move { Ok(if wait { "short-delay" } else { "local-test" }.into()) }
    })?
    .notebook(&uuid::Uuid::new_v4().to_string())?;
    home.insert_notes("one", "Offline")?;
    let started = std::time::Instant::now();
    let drained = async {
        while home.actor()?.pending()?.count > 0 {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        assert!(started.elapsed() >= Duration::from_secs(1));
        Ok(())
    };
    tokio::select! {
        result = home.hold(Duration::from_secs(30)) => panic!("hold ended: {result:?}"),
        result = tokio::time::timeout(Duration::from_secs(10), drained) => result.unwrap(),
    }
}

#[test]
fn local_row_ids() -> Result<()> {
    use generated::preferences;

    let db = SCHEMA.in_memory()?;
    let first = db.insert_returning(preferences::input("light"))?;
    let saved = db.upsert_many([
        preferences::input("new"),
        preferences::input("dark").set(preferences::ID, first.id),
        preferences::input("zero").set(preferences::ID, 0),
    ])?;
    assert_eq!(saved.iter().map(|row| row.id).collect::<Vec<_>>(), [2, 1, 0]);
    let row = db.find(preferences::key(first.id))?.unwrap();
    assert_eq!(row.value, "dark");
    Ok(())
}

#[test]
fn scoped_writes_cannot_replace_another_notebook() -> Result<()> {
    use generated::{MofuInserts, MofuScopes, comments};
    let db = SCHEMA.in_memory()?;
    db.execute(
        "CREATE TEMP TABLE comments(
            id TEXT PRIMARY KEY ON CONFLICT REPLACE, note TEXT,
            body TEXT UNIQUE ON CONFLICT REPLACE, notebook TEXT)",
        [],
    )?;
    let home = db.notebook("home")?;
    let other = db.notebook("HOME")?;
    other.insert_comments("A", "n", "keep")?;
    home.insert_returning(comments::input("a", "n", "first"))?;
    assert!(matches!(
        home.insert_comments("A", "n", "taken"),
        Err(Error::Sqlite(_))
    ));
    assert!(matches!(
        home.upsert(comments::input("b", "n", "keep")),
        Err(Error::Sqlite(_))
    ));
    let row = home
        .from(comments::TABLE)
        .filter(comments::ID.eq("a".to_owned()));
    assert!(matches!(
        row.update([comments::BODY.set("keep".to_owned())]),
        Err(Error::Sqlite(_))
    ));
    assert_eq!(row.first()?.unwrap().body, "first");
    assert_eq!(other.from(comments::TABLE).first()?.unwrap().body, "keep");
    Ok(())
}
