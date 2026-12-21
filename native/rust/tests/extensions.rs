#[path = "../../../examples/fieldbook/generated/mofu.rs"]
mod generated;
use example_color::ColorCode;
use generated::{SCHEMA, SPACE, pages, stock};
use mofu_ordered_list::OrderedList;
use mofu_rich_text::{Marks, RichText};
use mofu_spatial::{GeoBounds, GeoPoint, SpatialColumn};
use mofu_sync::{Client, Database, Result};

#[test]
fn concurrent_documents() -> Result<()> {
    let start = RichText::default().insert(0, "A😀B")?;
    let a = start.insert_with(1, "🐈", &[("bold".into(), "yes".into())].into())?;
    let b = start.delete(0..3)?;
    assert_eq!(a.merge(&b)?, b.merge(&a)?);
    assert_eq!(a.merge(&b)?.text(), "🐈");
    assert_eq!(a.merge(&b)?.runs()[0].marks["bold"], "yes");
    let list = OrderedList::default()
        .append("x")?
        .append("y")?
        .append("z")?;
    let id = &list.items()[1].id;
    let head = list.move_to(id, 0)?;
    let tail = list.move_to(id, 2)?;
    assert_eq!(head.merge(&tail)?, tail.merge(&head)?);
    assert_eq!(head.merge(&tail)?.items().len(), 3);
    assert_eq!(tail.merge(&list.remove(id)?)?.values(), ["x", "z"]);
    Ok(())
}

#[tokio::test]
async fn extension_round_trip() -> Result<()> {
    let Ok(server) = std::env::var("MOFU_TEST_FIELD") else {
        return Ok(());
    };
    let shared = std::env::var("MOFU_INTEROP").ok();
    let concurrent = std::env::var("MOFU_CONCURRENT").ok();
    let room = shared
        .clone()
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    if shared.is_none() {
        reqwest::get(format!(
            "{}/prepare/{room}",
            server.trim_end_matches("/sync")
        ))
        .await?
        .error_for_status()?;
    }
    let make = |token: &'static str| -> Result<_> {
        let db = Database::in_memory(SCHEMA, "demo")?;
        let client = Client::new(db.clone(), &server, move || async move { Ok(token.into()) })?;
        Ok((db, client.actor(SPACE, &room)?))
    };
    let (db, actor) = make("desktop")?;
    let page = db.from(pages::TABLE).filter(pages::ID.eq("one"));
    let supply = db.from(stock::TABLE).filter(stock::ID.eq("coffee"));
    if shared.is_none() {
        let mut row = pages::Row::new("one", "field");
        row.body = RichText::default().insert(0, "A😀B")?;
        row.checklist = OrderedList::default()
            .append("a")?
            .append("b")?
            .append("c")?;
        row.location = Some(GeoPoint::new(0.0, 179.99)?);
        row.space = Some(room.clone());
        db.insert(pages::TABLE, &row)?;
    }
    actor.sync().await?;
    let before = page.first()?.unwrap();
    assert!(ColorCode::new("#00gg00").is_err());
    let expected = match (&shared, &concurrent) {
        (None, _) => None,
        (_, Some(_)) => Some("#1A2B3C"),
        _ => Some("#22BB55"),
    };
    assert_eq!(before.accent.as_ref().map(ColorCode::hex), expected);
    assert_eq!(
        before.body.text(),
        if shared.is_none() || concurrent.is_some() {
            "A😀B"
        } else {
            "A😀B🐈東京"
        }
    );
    let across = GeoPoint::new(0.0, -179.99)?;
    assert_eq!(
        page.clone()
            .filter(pages::LOCATION.near(across, 2300.)?)
            .count()?,
        1
    );
    assert_eq!(
        page.clone()
            .filter(pages::LOCATION.near(across, 2000.)?)
            .count()?,
        0
    );
    let bounds = GeoBounds::new(-1., 1., 179., -179.)?;
    assert_eq!(
        page.clone()
            .filter(pages::LOCATION.within(bounds))
            .count()?,
        1
    );
    let quantity = supply.first()?.unwrap().quantity;
    assert_eq!(quantity.available("desktop"), 3);
    assert!(quantity.spend("desktop", 4, "bad").is_err());
    let next = quantity.spend("desktop", 1, "desktop1")?;
    assert_eq!(next.spend("desktop", 1, "desktop1")?, next);
    let list = &before.checklist;
    let removed = list.remove(&list.items().iter().find(|i| i.value == "c").unwrap().id)?;
    let body = before
        .body
        .format(2..3, "italic", Some("yes"))?
        .insert_with(before.body.len(), "🦀", &Marks::new())?;
    db.atomic(SPACE, &room, |_| {
        let accent = if concurrent.is_none() {
            Some(ColorCode::new("#1122FF")?)
        } else {
            before.accent.clone()
        };
        page.update([
            pages::BODY.set(body.clone()),
            pages::CHECKLIST.set(removed.clone()),
            pages::ACCENT.set(accent),
        ])?;
        supply.update([stock::QUANTITY.set(next.clone())])?;
        Ok(())
    })?;
    assert!(page.update([pages::BODY.set(before.body)]).is_err());
    actor.sync().await?;
    if let Some(path) = concurrent {
        actor.sync().await?;
        let after = page.first()?.unwrap();
        assert_eq!(after.title, "merged");
        assert_eq!(after.accent.unwrap().hex(), "#DD5500");
        assert_eq!(after.checklist.values(), ["beta", "a"]);
        assert_eq!(supply.first()?.unwrap().quantity.remaining(), 4);
        assert_eq!(actor.pending()?.count, 0);
        assert!(db.failures()?.is_empty());
        std::fs::write(path, after.body.text())?;
        return Ok(());
    }
    let (peer, reader) = make("reader")?;
    reader.sync().await?;
    let after = peer.from(pages::TABLE).first()?.unwrap();
    assert_eq!(after.body, body);
    assert_eq!(after.accent.unwrap().hex(), "#1122FF");
    assert_eq!(after.checklist, removed);
    assert_eq!(peer.from(stock::TABLE).first()?.unwrap().quantity, next);
    peer.from(stock::TABLE)
        .filter(stock::ID.eq("coffee"))
        .update([stock::QUANTITY.set(next.spend("desktop", 1, "bad")?)])?;
    reader.sync().await?;
    assert_eq!(peer.from(stock::TABLE).first()?.unwrap().quantity, next);
    assert_eq!(peer.failures()?.len(), 1);
    Ok(())
}
