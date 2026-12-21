use super::{Actor, Partition, Status};
use crate::{Error, Result};
use futures_util::{
    FutureExt,
    future::{BoxFuture, Shared},
};
use parking_lot::Mutex;
use std::{
    collections::HashMap,
    sync::{Arc, Weak},
    time::Duration,
};
use tokio::sync::watch;

#[derive(Clone, Copy, Hash, PartialEq, Eq)]
struct Policy {
    interval: Duration,
    realtime: bool,
}

#[derive(Default)]
pub(super) struct Holds(Mutex<HashMap<Policy, Weak<Session>>>);

struct Session {
    pages: Arc<Pages>,
    worker: Shared<BoxFuture<'static, std::result::Result<(), Arc<Error>>>>,
}

struct Pages {
    wake: watch::Sender<()>,
    readers: Mutex<Vec<(Partition, usize)>>,
}

impl Partition {
    fn same(&self, other: &Self) -> bool {
        self.table == other.table && self.partition == other.partition
    }

    /// Fetch a missing page on startup, reconnect and full resync.
    pub async fn hold(&self, interval: Duration) -> Result<()> {
        self.actor
            .follow(
                Policy {
                    interval,
                    realtime: false,
                },
                Some(self),
            )
            .await
    }

    #[cfg(feature = "realtime")]
    pub async fn hold_realtime(&self, interval: Duration) -> Result<()> {
        self.actor
            .follow(
                Policy {
                    interval,
                    realtime: true,
                },
                Some(self),
            )
            .await
    }
}

struct PageReader<'a>(&'a Pages, &'a Partition);

impl Drop for PageReader<'_> {
    fn drop(&mut self) {
        self.0.readers.lock().retain_mut(|(page, count)| {
            if page.same(self.1) {
                *count -= 1;
            }
            *count > 0
        });
    }
}

impl Pages {
    fn retain<'a>(&'a self, page: &'a Partition) -> PageReader<'a> {
        let mut active = self.readers.lock();
        if let Some((_, readers)) = active.iter_mut().find(|(p, _)| p.same(page)) {
            *readers += 1
        } else {
            active.push((page.clone(), 1));
            self.wake.send_replace(());
        }
        PageReader(self, page)
    }

    async fn ensure_loaded(&self) -> Result<()> {
        let pages: Vec<_> = self
            .readers
            .lock()
            .iter()
            .map(|(page, _)| page.clone())
            .collect();
        for page in pages {
            page.load_newest().await?;
        }
        Ok(())
    }
}

impl Actor {
    /// Callers sharing the same actor and policy drive one HTTP loop.
    /// Dropping the final future cancels the loop, including during backoff.
    pub async fn hold(&self, interval: Duration) -> Result<()> {
        self.follow(
            Policy {
                interval,
                realtime: false,
            },
            None,
        )
        .await
    }

    #[cfg(feature = "realtime")]
    pub async fn hold_realtime(&self, interval: Duration) -> Result<()> {
        self.follow(
            Policy {
                interval,
                realtime: true,
            },
            None,
        )
        .await
    }

    fn session(&self, policy: Policy) -> Arc<Session> {
        let mut active = self.0.holds.0.lock();
        if let Some(session) = active.get(&policy).and_then(Weak::upgrade)
            && session.worker.peek().is_none()
        {
            return session;
        }
        let pages = Arc::new(Pages {
            wake: watch::channel(()).0,
            readers: Mutex::default(),
        });
        let current = pages.clone();
        let actor = self.clone();
        let worker = async move { actor.run_hold(policy, current).await.map_err(Arc::new) }
            .boxed()
            .shared();
        let session = Arc::new(Session { pages, worker });
        active.retain(|_, run| run.strong_count() > 0);
        active.insert(policy, Arc::downgrade(&session));
        session
    }

    async fn follow(&self, policy: Policy, page: Option<&Partition>) -> Result<()> {
        if policy.interval.is_zero() {
            return Err(Error::Value("use a positive refresh interval".into()));
        }
        let session = self.session(policy);
        let _reader = page.map(|page| session.pages.retain(page));
        session.worker.clone().await.map_err(|e| match *e {
            Error::NotSignedIn => Error::NotSignedIn,
            Error::AccessDenied => Error::AccessDenied,
            Error::Ended => Error::Ended,
            Error::Incompatible => Error::Incompatible,
            Error::LocalConflict => Error::LocalConflict,
            Error::DifferentAccount => Error::DifferentAccount,
            _ => Error::Hold(e),
        })
    }

    async fn run_hold(&self, policy: Policy, pages: Arc<Pages>) -> Result<()> {
        let wake = pages.wake.subscribe();
        let refresh = self.refresh(policy.interval, &pages, wake);
        #[cfg(feature = "realtime")]
        if policy.realtime {
            return tokio::select! {
                result = refresh => result,
                result = self.notifications(pages.wake.clone()) => result,
            };
        }
        refresh.await
    }

    async fn refresh(
        &self,
        interval: Duration,
        pages: &Pages,
        mut wake: watch::Receiver<()>,
    ) -> Result<()> {
        let mut delay = 1000;
        let mut changes = self.db().observe();
        loop {
            let pass = async {
                self.sync_with_retries(0).await?;
                pages.ensure_loaded().await
            }
            .await;
            match pass {
                Ok(()) => delay = 1000,
                Err(
                    error @ (Error::Http(_)
                    | Error::HttpStatus { .. }
                    | Error::OutOfStep
                    | Error::Protocol(_)),
                ) => {
                    let wait = match error {
                        Error::HttpStatus {
                            retry_after: Some(header),
                            ..
                        } => retry_delay(&header, std::time::SystemTime::now()),
                        _ => 0,
                    };
                    tokio::time::sleep(Duration::from_millis(
                        wait.max(rand::random_range(250..=delay)),
                    ))
                    .await;
                    delay = (delay * 2).min(30000);
                    continue;
                }
                Err(e) => return Err(e),
            }
            let refresh = tokio::time::sleep(interval);
            tokio::pin!(refresh);
            loop {
                changes.borrow_and_update();
                // Also check commits made by another SQLite process. This
                // reads two local indexes and never polls the network early
                // unless we actually have something to send.
                if self.local(|db, name| db.needs_send(name)).await? {
                    break;
                }
                tokio::select! {
                    _ = &mut refresh => break,
                    _ = changes.changed() => (),
                    _ = wake.changed() => break,
                    _ = tokio::time::sleep(Duration::from_millis(500)) => (),
                }
            }
        }
    }
}

/// Dropping a request releases the exchange lock. Avoid leaving the
/// connection status stuck in Syncing when its task is cancelled.
pub(super) struct InFlight<'a>(pub(super) &'a watch::Sender<Status>);
impl Drop for InFlight<'_> {
    fn drop(&mut self) {
        self.0.send_if_modified(|status| {
            if *status != Status::Syncing {
                return false;
            }
            *status = Status::Idle;
            true
        });
    }
}

// Accept delta seconds and HTTP dates, bounded by the same timer range as
// the other clients. An invalid header leaves the normal backoff intact.
fn retry_delay(header: &str, now: std::time::SystemTime) -> u64 {
    const MAX: u64 = i32::MAX as u64;
    let value = header.trim();
    if !value.is_empty() && value.bytes().all(|b| b.is_ascii_digit()) {
        return value
            .parse::<u64>()
            .unwrap_or(MAX)
            .saturating_mul(1000)
            .min(MAX);
    }
    httpdate::parse_http_date(value)
        .ok()
        .and_then(|date| date.duration_since(now).ok())
        .map(|delay| delay.as_millis().min(MAX as u128) as u64)
        .unwrap_or_default()
}

#[test]
fn retry_delay_from_header() {
    let now = std::time::UNIX_EPOCH;
    assert_eq!(retry_delay(" 3 ", now), 3000);
    assert_eq!(retry_delay("Thu, 01 Jan 1970 00:00:12 GMT", now), 12000);
    assert_eq!(retry_delay("bad date", now), 0);
    assert_eq!(retry_delay("-3", now), 0);
    assert_eq!(
        retry_delay("999999999999999999999999", now),
        i32::MAX as u64
    );
}
