mod summary;
pub use summary::{ActorDelivery, DeliverySummary, SyncAttempt};
mod attachments;
mod hold;
use crate::pb::{from_actor::Message as Incoming, from_device::Message as Outgoing};
use crate::{
    ActorKind, Database, Error, HeldRange, Pending, Result, SqlValue, Table, pb,
    store::{Projection, list},
    wire,
};
pub use attachments::{DownloadOptions, Upload, UploadRejection};
use bytes::{Buf, BytesMut};
use futures_util::future::BoxFuture;
use prost::Message;
use serde_json::{Value as Json, json};
use std::{
    collections::HashMap,
    sync::{Arc, Weak},
    time::Duration,
};
use tokio::sync::{Mutex, watch};
use url::Url;

pub(crate) type Token = Arc<dyn Fn() -> BoxFuture<'static, Result<String>> + Send + Sync>;
#[derive(Clone)]
pub struct Client(Arc<ClientState>);
struct ClientState {
    db: Database,
    server: Url,
    token: Token,
    http: reqwest::Client,
    actors: parking_lot::Mutex<HashMap<String, Weak<Replica>>>,
}

pub(crate) fn valid_endpoint(url: &Url) -> bool {
    let local = matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    url.host().is_some()
        && url.username().is_empty()
        && url.password().is_none()
        && url.fragment().is_none()
        && (url.scheme() == "https" || (local && url.scheme() == "http"))
}

impl Client {
    pub fn new<F, Fut>(db: Database, server: &str, token: F) -> Result<Self>
    where
        F: Fn() -> Fut + Send + Sync + 'static,
        Fut: Future<Output = Result<String>> + Send + 'static,
    {
        let server = Url::parse(server)?;
        if !valid_endpoint(&server) || server.query().is_some() {
            return Err(Error::Value(
                "expected an HTTPS sync route without credentials, query or fragment".into(),
            ));
        }
        let http = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(120))
            .build()?;
        Ok(Self(Arc::new(ClientState {
            db,
            server,
            token: Arc::new(move || Box::pin(token())),
            http,
            actors: Default::default(),
        })))
    }
    pub fn actor(&self, kind: ActorKind, id: &str) -> Result<Actor> {
        self.named_actor(kind.name(), id)
    }
    fn named_actor(&self, kind: &str, id: &str) -> Result<Actor> {
        crate::scope::validate_id(id)?;
        let name = format!("{kind}/{id}");
        let mut actors = self.0.actors.lock();
        if let Some(found) = actors.get(&name).and_then(Weak::upgrade) {
            return Ok(Actor(found));
        }
        let mut url = self.0.server.clone();
        url.path_segments_mut()
            .map_err(|_| Error::Value("invalid URL".into()))?
            .pop_if_empty()
            .push(kind)
            .push(id);
        let def = self.0.db.named_projection(kind)?;
        let replica = Arc::new(Replica {
            client: self.clone(),
            name: name.clone(),
            url,
            def,
            gate: Mutex::new(()),
            holds: hold::Holds::default(),
            status: watch::channel(Status::Idle).0,
        });
        actors.retain(|_, v| v.strong_count() > 0);
        actors.insert(name, Arc::downgrade(&replica));
        Ok(Actor(replica))
    }
}
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub enum Status {
    Idle,
    Syncing,
    Synced,
    Offline,
    NotSignedIn,
    AccessDenied,
    Ended,
    Incompatible,
    LocalConflict,
}
struct Visit {
    page: Option<pb::Page>,
    attached: Option<pb::Attached>,
}
struct Replica {
    client: Client,
    name: String,
    url: Url,
    def: Projection,
    gate: Mutex<()>,
    holds: hold::Holds,
    status: watch::Sender<Status>,
}

#[derive(Clone)]
pub struct Actor(Arc<Replica>);
impl Actor {
    pub fn name(&self) -> &str {
        &self.0.name
    }
    pub fn status(&self) -> watch::Receiver<Status> {
        self.0.status.subscribe()
    }
    pub fn pending(&self) -> Result<Pending> {
        self.db().pending(self.name())
    }
    pub(crate) fn db(&self) -> &Database {
        &self.0.client.0.db
    }
    async fn local<T: Send + 'static>(
        &self,
        run: impl FnOnce(&Database, &str) -> Result<T> + Send + 'static,
    ) -> Result<T> {
        let name = self.name().to_owned();
        self.db().run(move |db| run(db, &name)).await
    }
    pub async fn remove_from_device(&self, discard_changes: bool) -> Result<()> {
        let _guard = self.0.gate.lock().await;
        self.local(move |db, name| db.remove(name, discard_changes))
            .await?;
        self.0.status.send_replace(Status::Idle);
        Ok(())
    }
    /// A complete HTTPS pass. Each command is reconstructed from committed SQLite state.
    pub async fn sync(&self) -> Result<()> {
        self.sync_with_retries(1).await
    }

    /// Limit retries of transient HTTP failures. Use zero to return the first error.
    pub async fn sync_with_retries(&self, retries: u32) -> Result<()> {
        self.perform(None, retries).await.map(|_| ())
    }
    pub async fn wait_for_pending_writes(&self) -> Result<()> {
        let pending = self.local(Database::pending).await?;
        if pending.count > 0 || pending.uploads > 0 {
            self.sync().await?;
        }
        Ok(())
    }

    async fn perform(&self, ask: Option<pb::Ask>, retries: u32) -> Result<Option<pb::Page>> {
        let _guard = self.0.gate.lock().await;
        self.0.status.send_replace(Status::Syncing);
        let _flight = hold::InFlight(&self.0.status);
        let mut attempt = 0;
        let outcome = loop {
            // Recover a lost receipt with a fresh hello before taking the
            // next command from SQLite. Never blindly repeat a POST.
            match self.exchange(ask.clone()).await {
                Err(Error::HttpStatus {
                    status: 408 | 500 | 502 | 503 | 504 | 520..=524,
                    retry_after: None,
                    ..
                }) if attempt < retries => {
                    let cap = (500_u64 << attempt.min(6)).min(30_000);
                    attempt += 1;
                    tokio::time::sleep(Duration::from_millis(rand::random_range(cap / 2..=cap)))
                        .await;
                }
                result => break result,
            }
        };
        let status = match &outcome {
            Ok(_) => Status::Synced,
            Err(Error::NotSignedIn) => Status::NotSignedIn,
            Err(Error::AccessDenied) => Status::AccessDenied,
            Err(Error::Ended) => Status::Ended,
            Err(Error::Incompatible) => Status::Incompatible,
            Err(Error::LocalConflict) => Status::LocalConflict,
            Err(Error::OutOfStep) => {
                self.local(|db, name| {
                    db.execute("UPDATE mofu_actors SET cursor=NULL WHERE name=?", [name])
                })
                .await?;
                Status::Offline
            }
            Err(_) => Status::Offline,
        };
        self.0.status.send_replace(status);
        outcome
    }
    async fn exchange(&self, ask: Option<pb::Ask>) -> Result<Option<pb::Page>> {
        let work = self.local(Database::pending).await?;
        let sending = work.count > 0 || work.uploads > 0;
        // The ask can carry the initial incremental pull. Pending writes
        // still need a preflight to detect a restored client id.
        if ask.is_none() || sending {
            self.visit(None).await?;
        }
        if sending {
            let through = work.last;
            self.register_files(false).await?;
            while self
                .local(move |db, name| db.waiting(name, through))
                .await?
            {
                let batch = self.local(Database::batch).await?.ok_or(Error::OutOfStep)?;
                if self.register_files(true).await? {
                    continue;
                }
                let push = wire::push(&batch, &self.0.def)?;
                self.visit(Some(Outgoing::Push(push))).await?;
            }
        }
        let page = if let Some(ask) = ask {
            loop {
                let page = self.visit(Some(Outgoing::Ask(ask.clone()))).await?.page;
                if page.is_some() {
                    break page;
                }
            }
        } else {
            None
        };
        if sending {
            self.send_files().await?;
        }
        Ok(page)
    }

    async fn request(
        &self,
        method: reqwest::Method,
        path: &[&str],
    ) -> Result<reqwest::RequestBuilder> {
        let mut url = self.0.url.clone();
        if !path.is_empty() {
            url.path_segments_mut()
                .map_err(|_| Error::Value("invalid URL".into()))?
                .extend(path);
        }
        let client = &self.0.client.0;
        let token = (client.token)().await?;
        if token.is_empty() {
            return Err(Error::NotSignedIn);
        }
        Ok(client.http.request(method, url).bearer_auth(token))
    }

    async fn visit(&self, command: Option<Outgoing>) -> Result<Visit> {
        let row = self.local(Database::hello).await?;
        let mut body = Vec::new();
        wire::encode(&mut body, Outgoing::Hello(wire::hello(&row, &self.0.def)?))?;
        let ask = if let Some(Outgoing::Ask(a)) = &command {
            Some((a.request, a.table.clone()))
        } else {
            None
        };
        let file = if let Some(Outgoing::Attach(a)) = &command {
            Some(a.id.clone())
        } else {
            None
        };
        if let Some(message) = command {
            wire::encode(&mut body, message)?;
        }
        let mut response = self
            .request(reqwest::Method::POST, &[])
            .await?
            .header("content-type", wire::TYPE)
            .body(body)
            .send()
            .await?;
        match response.status().as_u16() {
            200 => {}
            401 => return Err(Error::NotSignedIn),
            403 => return Err(Error::AccessDenied),
            status => {
                let header = |key: &str| {
                    response
                        .headers()
                        .get(key)
                        .and_then(|value| value.to_str().ok())
                };
                let request_id = header("cf-ray").filter(|id| {
                    id.split_once('-').is_some_and(|(hash, region)| {
                        (12..=24).contains(&hash.len())
                            && hash.bytes().all(|b| b.is_ascii_hexdigit())
                            && region.len() == 3
                            && region.bytes().all(|b| b.is_ascii_uppercase())
                    })
                });
                return Err(Error::HttpStatus {
                    status,
                    request_id: request_id.map(str::to_owned),
                    retry_after: header("retry-after").map(str::to_owned),
                });
            }
        }
        if response
            .headers()
            .get("content-type")
            .and_then(|h| h.to_str().ok())
            .and_then(|s| s.split(';').next())
            != Some(wire::TYPE)
        {
            return Err(Error::Protocol("unexpected content type".into()));
        }
        let mut bytes = BytesMut::new();
        let mut welcome = None;
        let mut caught_up = false;
        let mut more = false;
        let mut page = None;
        let mut attached = None;
        while let Some(chunk) = response.chunk().await? {
            bytes.extend_from_slice(&chunk);
            while bytes.len() >= 4 {
                let size = (&bytes[..4]).get_u32() as usize;
                if size == 0 || size > wire::MAX_FRAME {
                    return Err(Error::Protocol("invalid frame size".into()));
                }
                if bytes.len() < size + 4 {
                    break;
                }
                bytes.advance(4);
                let frame = pb::FromActor::decode(bytes.split_to(size))?;
                match frame.message {
                    Some(Incoming::Welcome(w)) if welcome.is_none() => {
                        if w.last_batch > wire::num(&row["lastBatch"])? {
                            self.local(|db, _| db.restore()).await?;
                            return Err(Error::OutOfStep);
                        }
                        welcome = Some(w);
                    }
                    Some(Incoming::Refused(r)) => {
                        return Err(match r.reason() {
                            pb::refused::Reason::Unauthenticated => Error::NotSignedIn,
                            pb::refused::Reason::Ended => Error::Ended,
                            _ => Error::AccessDenied,
                        });
                    }
                    Some(Incoming::Incompatible(_)) => return Err(Error::Incompatible),
                    Some(Incoming::Changes(c)) => {
                        let w = welcome
                            .as_ref()
                            .ok_or_else(|| Error::Protocol("expected a welcome".into()))?;
                        let info = wire::info(w, &c)?;
                        let mode = if c.after.is_some() { "changes" } else { "full" };
                        let rows = Json::Array(
                            c.changes
                                .into_iter()
                                .map(|item| wire::change(item, &c.names))
                                .collect::<Result<_>>()?,
                        );
                        more = c.more;
                        caught_up |= c.caught_up;
                        self.local(move |db, name| db.receive(name, mode, info, rows, more))
                            .await?;
                    }
                    Some(Incoming::Attached(a))
                        if caught_up
                            && !more
                            && attached.is_none()
                            && file.as_ref() == Some(&a.id) =>
                    {
                        attached = Some(a);
                    }
                    Some(Incoming::Page(p)) if caught_up && !more && page.is_none() => {
                        let (request, table) = ask
                            .as_ref()
                            .ok_or_else(|| Error::Protocol("unexpected page".into()))?;
                        if p.request != *request {
                            return Err(Error::Protocol("unexpected page id".into()));
                        }
                        let ranges=p.ranges.iter().map(|r|json!({
                            "partition": r.partition.clone().map(wire::json_value),"after":r.after,"through":r.through
                        })).collect::<Vec<_>>();
                        let info = json!({"table":table,"ranges":ranges,"version":p.version});
                        let rows = Json::Array(
                            p.rows
                                .iter()
                                .map(|c| wire::change(c.clone(), &p.names))
                                .collect::<Result<_>>()?,
                        );
                        self.local(move |db, name| db.receive(name, "page", info, rows, false))
                            .await?;
                        page = Some(p);
                    }
                    _ => return Err(Error::Protocol("unexpected message".into())),
                }
            }
        }
        if !bytes.is_empty() || !caught_up || more {
            return Err(Error::Protocol("incomplete response".into()));
        }
        Ok(Visit { page, attached })
    }

    fn page_table<R>(&self, table: Table<R>) -> Result<&Json> {
        self.0
            .def
            .tables
            .get(table.name)
            .filter(|spec| {
                table.actor == self.name().split('/').next()
                    && (!spec["partitionBy"].is_null() || spec["paged"] == true)
            })
            .ok_or_else(|| {
                Error::Schema(format!(
                    "{} is not paged or partitioned for this actor",
                    table.name
                ))
            })
    }
    pub fn partition<R>(&self, table: Table<R>, value: impl Into<SqlValue>) -> Result<Partition> {
        let spec = self.page_table(table)?;
        let partition = key_value(value.into())?;
        if spec["partitionBy"].is_null() != partition.is_null() {
            return Err(Error::Value(format!(
                "check the partition value of {}",
                table.name
            )));
        }
        Ok(Partition {
            actor: self.clone(),
            table: table.name,
            partition,
            paged: spec["paged"] == true,
        })
    }
    pub async fn load_rows<R>(&self, table: Table<R>, keys: Vec<Vec<SqlValue>>) -> Result<()> {
        let columns = list(self.page_table(table)?, "key")?.len();
        let mut remaining = keys
            .into_iter()
            .map(|key| {
                if key.len() != columns {
                    return Err(Error::Value("wrong key length".into()));
                }
                wire::key(&key.into_iter().map(key_value).collect::<Result<Vec<_>>>()?)
            })
            .collect::<Result<Vec<_>>>()?;
        while !remaining.is_empty() {
            let ask = pb::Ask {
                table: table.name.into(),
                request: 1,
                of: Some(pb::ask::Of::Keys(pb::ask::Keys {
                    keys: remaining.iter().take(100).cloned().collect(),
                })),
            };
            let page = self
                .perform(Some(ask), 1)
                .await?
                .ok_or_else(|| Error::Protocol("expected a page".into()))?;
            let mut read = page.gone;
            for row in page.rows {
                if page
                    .names
                    .get(row.table as usize)
                    .is_some_and(|n| n.table == table.name)
                {
                    read.extend(row.key);
                }
            }
            let before = remaining.len();
            remaining.retain(|k| !read.contains(k));
            if remaining.len() == before {
                return Err(Error::Protocol("no keys answered".into()));
            }
        }
        Ok(())
    }
}
pub(crate) fn key_value(v: SqlValue) -> Result<Json> {
    Ok(match v {
        SqlValue::Null => Json::Null,
        SqlValue::Integer(n) => json!(n),
        SqlValue::Real(n) if n.is_finite() => json!(n),
        SqlValue::Text(s) => json!(s),
        _ => return Err(Error::Value("keys need text or finite numbers".into())),
    })
}

#[derive(Clone)]
pub struct Partition {
    actor: Actor,
    table: &'static str,
    partition: Json,
    paged: bool,
}
impl Partition {
    pub fn ranges(&self) -> Result<Vec<HeldRange>> {
        self.actor
            .db()
            .ranges(self.actor.name(), self.table, &self.partition)
    }
    async fn ask(&self, side: Option<pb::ask::partition::Side>) -> Result<()> {
        let ask = pb::Ask {
            table: self.table.into(),
            request: 1,
            of: Some(pb::ask::Of::Partition(pb::ask::Partition {
                partition: Some(wire::value(&self.partition, false)?),
                side,
            })),
        };
        self.actor.perform(Some(ask), 1).await?;
        Ok(())
    }
    pub async fn load_newest(&self) -> Result<()> {
        if !self.ranges()?.last().is_some_and(|r| r.through.is_none()) {
            self.ask(None).await?;
        }
        if !self.paged {
            while let Some(r) = self.ranges()?.last().filter(|r| r.after > 0) {
                self.ask(Some(pb::ask::partition::Side::Before(r.after)))
                    .await?;
            }
        }
        Ok(())
    }
    pub async fn load_older(&self, range: Option<HeldRange>) -> Result<()> {
        let ranges = self.ranges()?;
        let Some(r) = range.or_else(|| ranges.last().copied()) else {
            return self.load_newest().await;
        };
        if r.after > 0
            && !ranges
                .iter()
                .any(|x| x.after < r.after && x.through.is_none_or(|v| v >= r.after))
        {
            self.ask(Some(pb::ask::partition::Side::Before(r.after)))
                .await?
        }
        Ok(())
    }
    pub async fn load_newer(&self, range: HeldRange) -> Result<()> {
        if let Some(after) = range.through
            && !self
                .ranges()?
                .iter()
                .any(|x| x.after <= after && x.through.is_none_or(|v| v > after))
        {
            self.ask(Some(pb::ask::partition::Side::After(after)))
                .await?;
        }
        Ok(())
    }
    pub async fn load_around(&self, arrival: u64) -> Result<()> {
        self.load_newest().await?;
        let place = HeldRange {
            after: arrival,
            through: Some(arrival),
        };
        self.load_older(Some(place)).await?;
        self.load_newer(place).await
    }
}

#[cfg(feature = "realtime")]
impl Actor {
    async fn notifications(&self, wake: watch::Sender<()>) -> Result<()> {
        let mut url = self.0.url.clone();
        url.set_scheme(if url.scheme() == "https" { "wss" } else { "ws" })
            .map_err(|_| Error::Value("Invalid WebSocket URL".into()))?;
        url.set_query(Some("notify"));
        let account = self.local(|db, _| db.account()).await?;
        let row = json!({"account":account,"client":uuid::Uuid::new_v4().to_string()});
        let hello = wire::hello(&row, &self.0.def)?;
        let handshake = pb::FromDevice {
            message: Some(Outgoing::Hello(hello)),
        }
        .encode_to_vec();
        let mut delay = 1000;
        loop {
            if let Ok(token) = (self.0.client.0.token)().await {
                let _ = listen(&url, &token, &handshake, &wake, &mut delay).await;
            }
            tokio::time::sleep(Duration::from_millis(rand::random_range(250..=delay))).await;
            delay = (delay * 2).min(30_000);
        }
    }
}

#[cfg(feature = "realtime")]
async fn listen(
    url: &Url,
    token: &str,
    handshake: &[u8],
    wake: &watch::Sender<()>,
    delay: &mut u64,
) -> std::result::Result<(), Box<dyn std::error::Error + Send + Sync>> {
    use futures_util::{SinkExt, StreamExt};
    use tokio_tungstenite::{
        connect_async_with_config,
        tungstenite::{Message as Frame, client::IntoClientRequest, protocol::WebSocketConfig},
    };
    let mut request = url.as_str().into_client_request()?;
    request
        .headers_mut()
        .insert("Authorization", format!("Bearer {token}").parse()?);
    let config = WebSocketConfig::default()
        .max_message_size(Some(64 * 1024))
        .max_frame_size(Some(64 * 1024));
    let (mut connection, _) = tokio::time::timeout(
        Duration::from_secs(30),
        connect_async_with_config(request, Some(config), false),
    )
    .await??;
    connection.send(Frame::binary(handshake.to_vec())).await?;
    let mut heartbeat = tokio::time::interval(Duration::from_secs(30));
    heartbeat.tick().await;
    let mut awaiting = false;
    loop {
        tokio::select! {
            _=heartbeat.tick()=>{
                if awaiting {break;}
                awaiting=true;
                connection.send(Frame::text("ping")).await?;
            },
            message=connection.next()=>{
                let Some(frame)=message else{break};
                match frame? {
                    Frame::Binary(bytes)=>{
                        // Refresh once on welcome to cover a commit during connection.
                        wake.send_replace(());
                        if !matches!(pb::FromActor::decode(bytes)?.message, Some(Incoming::Welcome(_))) {break;}
                        *delay=1000;
                    }
                    Frame::Text(text) if text=="changed"=>{wake.send_replace(());}
                    Frame::Text(text) if text=="pong"=>awaiting=false,
                    Frame::Close(_)=>break,
                    _=>()
                }
            }
        }
    }
    Ok(())
}
