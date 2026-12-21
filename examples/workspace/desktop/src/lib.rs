pub mod sync_gen;

use mofu_sync::{Actor, Client, Database, Query, Result, Scope, SyncToken};
use sync_gen::{MofuScopes, PERSON, messages};

pub struct Workspace {
    pub db: Database,
    pub person: Actor,
    pub group: Scope,
}

impl Workspace {
    pub fn new<F, Fut>(
        db: Database,
        origin: &str,
        identity: &str,
        id: &str,
        login: F,
    ) -> Result<Self>
    where
        F: Fn() -> Fut + Send + Sync + 'static,
        Fut: Future<Output = Result<String>> + Send + 'static,
    {
        let base = origin.trim_end_matches('/');
        let token = SyncToken::new(&format!("{base}/api/mofu/token"), identity, login)?;
        let client = Client::new(db.clone(), &format!("{base}/sync"), token.provider())?;
        Ok(Self {
            db,
            person: client.actor(PERSON, identity)?,
            group: client.workspace(id)?,
        })
    }

    pub async fn refresh(&self) -> Result<()> {
        tokio::try_join!(self.person.sync(), self.group.sync())?;
        Ok(())
    }

    pub fn messages(&self, channel: &str) -> Query<messages::Row> {
        self.group
            .from(messages::TABLE)
            .filter(messages::CHANNEL_ID.eq(channel))
            .order_by(messages::TABLE.by_arrival())
            .order_by(messages::ID.asc())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sync_gen::{MofuInserts, SCHEMA, channels, files, my_tasks, tasks};
    use mofu_sync::Error;

    #[tokio::test]
    async fn workspace() -> Result<()> {
        let Ok(origin) = std::env::var("MOFU_WORKSPACE_URL") else {
            return Ok(());
        };
        let id = std::env::var("MOFU_WORKSPACE").unwrap();
        let user = std::env::var("MOFU_ACCOUNT").unwrap();
        let db = Database::in_memory(SCHEMA, &user)?;
        let session = Workspace::new(db, &origin, &user, &id, || async {
            std::env::var("MOFU_LOGIN").map_err(|_| Error::NotSignedIn)
        })?;
        session.refresh().await?;
        let db = &session.db;
        assert_eq!(db.from(my_tasks::TABLE).first()?.unwrap().title, "Ship it");
        let channel = db.from(channels::TABLE).first()?.unwrap().id;
        session
            .group
            .actor()?
            .partition(messages::TABLE, channel.clone())?
            .load_newest()
            .await?;
        let mut stream = session.messages(&channel).watch();
        let rows = stream.next().await?;
        assert_eq!(
            rows.iter().map(|m| m.body.as_str()).collect::<Vec<_>>(),
            ["First", "Second"]
        );
        let task = db.from(tasks::TABLE).filter(tasks::ID.eq("release"));
        let current = task.first()?.unwrap();
        assert_eq!(current.votes, 1);
        assert_eq!(current.notes.text(), "Swift + Kotlin");
        let notes = current.notes.insert(current.notes.len(), " + Rust")?;
        task.update([
            tasks::NOTES.set(notes),
            tasks::DONE.set(true),
            tasks::VOTES + 1,
        ])?;
        assert_eq!(
            db.from(tasks::TABLE)
                .filter(tasks::TABLE.is_pending())
                .count()?,
            1
        );
        let kotlin = session
            .group
            .from(files::TABLE)
            .filter(files::ID.eq("kotlin"))
            .first()?
            .unwrap()
            .file;
        assert_eq!(kotlin.name.as_deref(), Some("kotlin.bin"));
        let bytes = session
            .group
            .download_with(
                &kotlin,
                mofu_sync::DownloadOptions {
                    cache: true,
                    ..Default::default()
                },
            )
            .await?;
        assert!(bytes.iter().all(|b| *b == 75));
        assert_eq!(bytes.len(), 9 * 1024 * 1024);
        assert_eq!(
            session.group.local_attachment(&kotlin)?.as_ref(),
            Some(&bytes)
        );
        assert!(session.group.evict_attachment(&kotlin, false)?);
        session.group.atomic(|tx| {
            let mut file =
                tx.create_attachment(&vec![82; bytes.len()], "application/octet-stream")?;
            file.name = Some("rust.bin".into());
            tx.insert_messages("third", channel, user, "Third")?;
            tx.insert_files("rust", "third", "file", file)
        })?;
        assert_eq!(stream.next().await?.last().unwrap().body, "Third");
        if std::env::var_os("MOFU_FILE_FAULT").is_some() {
            let err = session.group.sync().await.unwrap_err();
            assert!(err.to_string().contains("503"), "{err}");
            assert_eq!(session.group.uploads()?[0].sent, 8 * 1024 * 1024);
        }
        session.group.sync().await?;
        assert!(session.group.uploads()?.is_empty());
        assert_eq!(
            db.from(tasks::TABLE)
                .filter(tasks::TABLE.is_pending())
                .count()?,
            0
        );
        assert_eq!(
            db.from(messages::TABLE)
                .filter(messages::TABLE.arrived_after(0))
                .count()?,
            3
        );
        session.person.sync().await?;
        assert!(db.from(my_tasks::TABLE).first()?.unwrap().done);
        Ok(())
    }

    #[test]
    fn offline() -> Result<()> {
        let db = Database::in_memory(SCHEMA, "me")?;
        let session = Workspace::new(db, "https://workspace.example", "me", "team", || async {
            Err(Error::NotSignedIn)
        })?;
        session.db.insert(
            messages::TABLE,
            &messages::Row::new("team", "1", "general", "me", "Local"),
        )?;
        let q = session.messages("general");
        assert_eq!(q.first()?.unwrap().body, "Local");
        assert_eq!(q.filter(messages::TABLE.is_pending()).count()?, 1);
        Ok(())
    }
}
