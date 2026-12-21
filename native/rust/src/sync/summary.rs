use super::Client;
use crate::{Database, Result, Scope, Subscription};

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ActorDelivery {
    pub kind: String,
    pub id: String,
    pub writes: i64,
    pub uploads: i64,
    pub failures: i64,
    pub rejected_uploads: i64,
}

impl ActorDelivery {
    pub fn needs_sync(&self) -> bool {
        self.writes > 0 || self.uploads > 0
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Default)]
pub struct DeliverySummary {
    pub actors: Vec<ActorDelivery>,
}

impl DeliverySummary {
    pub fn writes(&self) -> i64 {
        self.actors.iter().map(|a| a.writes).sum()
    }
    pub fn uploads(&self) -> i64 {
        self.actors.iter().map(|a| a.uploads).sum()
    }
    pub fn failures(&self) -> i64 {
        self.actors.iter().map(|a| a.failures).sum()
    }
    pub fn rejected_uploads(&self) -> i64 {
        self.actors.iter().map(|a| a.rejected_uploads).sum()
    }
    pub fn needs_sync(&self) -> bool {
        self.actors.iter().any(ActorDelivery::needs_sync)
    }

    fn read(db: &Database, actor: Option<String>) -> Result<Self> {
        if !db.has_sync_storage() {
            return Ok(Self::default());
        }
        let rows = db.sql(include_str!("../../../sql/mofu/delivery.sql"), [actor])?;
        let actors = rows
            .into_iter()
            .map(|row| {
                Ok(ActorDelivery {
                    kind: row.decode(0)?,
                    id: row.decode(1)?,
                    writes: row.decode(2)?,
                    uploads: row.decode(3)?,
                    failures: row.decode(4)?,
                    rejected_uploads: row.decode(5)?,
                })
            })
            .collect::<Result<_>>()?;
        Ok(Self { actors })
    }
}

impl Database {
    pub fn delivery(&self) -> Result<DeliverySummary> {
        DeliverySummary::read(self, None)
    }
    pub fn watch_delivery(&self) -> Subscription<DeliverySummary> {
        self.watch(Self::delivery)
    }
}

impl Scope {
    pub fn delivery(&self) -> Result<DeliverySummary> {
        DeliverySummary::read(
            self.database(),
            Some(format!("{}/{}", self.kind().name(), self.id())),
        )
    }
    pub fn watch_delivery(&self) -> Subscription<DeliverySummary> {
        self.watch(Self::delivery)
    }
}

#[derive(Debug)]
pub struct SyncAttempt {
    pub actor: ActorDelivery,
    pub result: Result<()>,
}

impl Client {
    /// Attempt every actor with unsent work in this snapshot. A failure on
    /// one actor leaves the others eligible. Drop the future to cancel.
    pub async fn sync_pending(&self) -> Result<Vec<SyncAttempt>> {
        let state = self.0.db.run(Database::delivery).await?;
        let mut attempts = Vec::new();
        for actor in state.actors.into_iter().filter(ActorDelivery::needs_sync) {
            let result = async { self.named_actor(&actor.kind, &actor.id)?.sync().await }.await;
            attempts.push(SyncAttempt { actor, result });
        }
        Ok(attempts)
    }
}
