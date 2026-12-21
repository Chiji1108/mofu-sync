use crate::{Error, Result, sync::Token};
use futures_util::future::BoxFuture;
use serde::Deserialize;
use std::{
    sync::Arc,
    time::{Duration, Instant, SystemTime},
};
use tokio::sync::{Mutex, watch};
use url::Url;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Reply {
    identity: String,
    token: String,
    server_time: u64,
    expires_at: u64,
}

struct Lease {
    token: String,
    start: Instant,
    wall: SystemTime,
    refresh: Duration,
}

struct Inner {
    http: reqwest::Client,
    endpoint: Url,
    identity: String,
    session: Token,
    lease: watch::Sender<Arc<Mutex<Option<Lease>>>>,
}

/// A single account's renewable, in-memory credential. Pass
/// `token.provider()` to [Client::new](crate::Client::new) to share it
/// between all actors. The original login is sent only to the issuer.
#[derive(Clone)]
pub struct SyncToken(Arc<Inner>);

impl SyncToken {
    pub fn new<F, Fut>(endpoint: &str, identity: &str, session: F) -> Result<Self>
    where
        F: Fn() -> Fut + Send + Sync + 'static,
        Fut: Future<Output = Result<String>> + Send + 'static,
    {
        let endpoint = Url::parse(endpoint)?;
        if identity.is_empty() || !crate::sync::valid_endpoint(&endpoint) {
            return Err(Error::Value(
                "expected an HTTPS credential endpoint and account ID".into(),
            ));
        }
        let http = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(30))
            .build()?;
        Ok(Self(Arc::new(Inner {
            http,
            endpoint,
            identity: identity.into(),
            session: Arc::new(move || Box::pin(session())),
            lease: watch::Sender::new(Arc::new(Mutex::new(None))),
        })))
    }

    pub fn provider(
        &self,
    ) -> impl Fn() -> BoxFuture<'static, Result<String>> + Send + Sync + 'static {
        let provider = self.clone();
        move || {
            let provider = provider.clone();
            Box::pin(async move { provider.value().await })
        }
    }

    pub async fn invalidate(&self) {
        // Never wait for a login provider or an HTTP response to sign out.
        // Every waiter on the previous lease drops its in-flight work.
        self.0.lease.send_replace(Arc::new(Mutex::new(None)));
    }

    pub async fn value(&self) -> Result<String> {
        let mut current = self.0.lease.subscribe();
        let lease = current.borrow().clone();
        tokio::select! {
            biased;
            _ = current.changed() => Err(Error::NotSignedIn),
            value = self.cached_or_issue(&lease) => {
                if current.has_changed().unwrap_or(true) { Err(Error::NotSignedIn) }
                else { value }
            }
        }
    }

    async fn cached_or_issue(&self, lease: &Mutex<Option<Lease>>) -> Result<String> {
        let inner = &self.0;
        let mut cache = lease.lock().await;
        if let Some(lease) = cache.as_ref()
            && lease.start.elapsed() < lease.refresh
            && lease.wall.elapsed().unwrap_or_default() < lease.refresh
        {
            return Ok(lease.token.clone());
        }
        *cache = None;
        let credential = (inner.session)().await?;
        if credential.is_empty() {
            return Err(Error::NotSignedIn);
        }
        let start = Instant::now();
        let wall = SystemTime::now();
        let mut response = inner
            .http
            .post(inner.endpoint.clone())
            .bearer_auth(credential)
            .send()
            .await?;
        match response.status().as_u16() {
            401 | 403 => return Err(Error::NotSignedIn),
            200 => {}
            code => {
                return Err(Error::Protocol(format!(
                    "token issuer returned HTTP {code}"
                )));
            }
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await? {
            if bytes.len() + chunk.len() > 16_384 {
                return Err(Error::Protocol("credential response too large".into()));
            }
            bytes.extend_from_slice(&chunk);
        }
        let reply: Reply = serde_json::from_slice(&bytes)?;
        if reply.identity != inner.identity {
            return Err(Error::NotSignedIn);
        }
        if reply.token.is_empty()
            || reply.token.len() > 8192
            || !reply.token.bytes().all(|b| b.is_ascii_graphic())
            || reply.server_time == 0
            || reply.expires_at <= reply.server_time
        {
            return Err(Error::Protocol("invalid sync credential".into()));
        }
        let ttl = (reply.expires_at - reply.server_time).min(3_600_000);
        let refresh = Duration::from_millis(ttl - (ttl / 5).min(30_000));
        if start.elapsed() >= refresh {
            return Err(Error::Protocol("credential expired during issuance".into()));
        }
        *cache = Some(Lease {
            token: reply.token.clone(),
            start,
            wall,
            refresh,
        });
        Ok(reply.token)
    }
}
