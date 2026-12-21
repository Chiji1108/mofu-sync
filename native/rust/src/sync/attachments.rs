use super::{Actor, Outgoing};
use crate::{Attachment, Database, Error, Result, Scope, SqlValue, Subscription, params, pb};
use pb::attached::{Answer, Refusal};
use reqwest::Method;

const PART: usize = 8_388_608;
const UPLOADS: &str = include_str!("../../../sql/mofu/uploads.sql");
const ANSWER: &str = include_str!("../../../sql/mofu/file-answer.sql");
const DATA: &str = include_str!("../../../sql/mofu/file-data.sql");
const PROGRESS: &str = include_str!("../../../sql/mofu/file-progress.sql");

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum UploadRejection {
    TooLarge,
    IdTaken,
    Restored,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Upload {
    pub id: String,
    pub size: u64,
    pub sent: u64,
    pub rejected: Option<UploadRejection>,
}

#[derive(Debug, Clone, Copy)]
pub struct DownloadOptions {
    pub max_bytes: u64,
    pub cache: bool,
}
impl Default for DownloadOptions {
    fn default() -> Self {
        Self {
            max_bytes: 32 * 1024 * 1024,
            cache: false,
        }
    }
}

struct Sending {
    status: Upload,
    media_type: String,
    upload: Option<String>,
    marks: Vec<String>,
}

fn valid_id(value: &str) -> bool {
    value.len() == 32
        && value
            .bytes()
            .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
}

impl Attachment {
    fn check(&self, limit: u64) -> Result<()> {
        if !valid_id(&self.id)
            || !(1..=83_886_080_000).contains(&self.size)
            || serde_json::to_vec(self)?.len() > 4096
        {
            return Err(Error::Value(
                "expected a nonempty attachment with a valid reference of at most 4096 bytes"
                    .into(),
            ));
        }
        if self.size > limit || self.size > isize::MAX as u64 {
            return Err(Error::AttachmentExceedsLimit);
        }
        Ok(())
    }
}

fn sending(db: &Database, owner: &str) -> Result<Vec<Sending>> {
    db.sql(UPLOADS, [owner])?
        .into_iter()
        .map(|row| {
            let marks: Vec<String> = serde_json::from_str(&row.decode::<String>(5)?)?;
            let size = row.decode::<i64>(1)? as u64;
            let rejected = match row.decode::<String>(3)?.as_str() {
                "tooLarge" => Some(UploadRejection::TooLarge),
                "idTaken" => Some(UploadRejection::IdTaken),
                "restored" => Some(UploadRejection::Restored),
                "unsent" => None,
                _ => return Err(Error::Value("invalid attachment state".into())),
            };
            let sent = size.min(marks.len() as u64 * PART as u64);
            Ok(Sending {
                status: Upload {
                    id: row.decode(0)?,
                    size,
                    sent,
                    rejected,
                },
                media_type: row.decode(2)?,
                upload: row.decode(4)?,
                marks,
            })
        })
        .collect()
}

fn keep(db: &Database, owner: &str, file: &Attachment, bytes: &[u8], made: bool) -> Result<()> {
    db.with_write(|tx| {
        tx.execute("INSERT INTO mofu_files(actor,id,size,type,made,state,touched) VALUES(?,?,?,?,?,?,unixepoch())",
            params![owner,file.id,file.size as i64,file.media_type,made,if made{"unsent"}else{"stored"}])?;
        for (i,chunk) in bytes.chunks(PART).enumerate() {
            tx.execute("INSERT INTO mofu_file_chunks(actor,id,part,bytes) VALUES(?,?,?,?)",params![owner,file.id,i as i64+1,chunk])?;
        }
        Ok(())
    })
}

impl Scope {
    fn owner(&self) -> String {
        format!("{}/{}", self.kind().name(), self.id())
    }

    /// Call from a scope transaction to commit a file and its row together.
    pub fn create_attachment(&self, bytes: &[u8], media_type: &str) -> Result<Attachment> {
        let file = Attachment {
            id: uuid::Uuid::new_v4().simple().to_string(),
            size: bytes.len() as u64,
            media_type: if media_type.is_empty() {
                "application/octet-stream"
            } else {
                media_type
            }
            .into(),
            name: None,
            meta: None,
        };
        file.check(u64::MAX)?;
        keep(self.database(), &self.owner(), &file, bytes, true)?;
        Ok(file)
    }

    pub fn uploads(&self) -> Result<Vec<Upload>> {
        Ok(sending(self.database(), &self.owner())?
            .into_iter()
            .map(|f| f.status)
            .collect())
    }
    pub fn watch_uploads(&self) -> Subscription<Vec<Upload>> {
        self.watch(Self::uploads)
    }

    pub fn local_attachment(&self, file: &Attachment) -> Result<Option<Vec<u8>>> {
        self.local_attachment_with_limit(file, DownloadOptions::default().max_bytes)
    }
    pub fn local_attachment_with_limit(
        &self,
        file: &Attachment,
        max_bytes: u64,
    ) -> Result<Option<Vec<u8>>> {
        file.check(max_bytes)?;
        let rows = self.database().sql(
            DATA,
            params![self.owner(), file.id, file.size as i64, file.media_type],
        )?;
        if rows.is_empty() {
            return Ok(None);
        }
        let mut data = Vec::with_capacity(file.size as usize);
        for mut row in rows {
            if let Some(SqlValue::Blob(chunk)) = row.values.pop() {
                data.extend_from_slice(&chunk)
            }
        }
        if data.len() != file.size as usize {
            return Err(Error::Value("incomplete local attachment".into()));
        }
        Ok(Some(data))
    }
    pub async fn download(&self, file: &Attachment) -> Result<Vec<u8>> {
        self.download_with(file, DownloadOptions::default()).await
    }
    pub async fn download_with(
        &self,
        file: &Attachment,
        options: DownloadOptions,
    ) -> Result<Vec<u8>> {
        file.check(options.max_bytes)?;
        let actor = self.actor().ok();
        let _guard = match actor {
            Some(actor) => Some(actor.0.gate.lock().await),
            None => None,
        };
        let scope = self.clone();
        let reference = file.clone();
        if let Some(data) = self
            .database()
            .run(move |_| scope.local_attachment_with_limit(&reference, options.max_bytes))
            .await?
        {
            return Ok(data);
        }
        let actor = self.actor()?;
        let mut response = actor
            .request(Method::GET, &["attachments", &file.id])
            .await?
            .send()
            .await?;
        match response.status().as_u16() {
            200 => (),
            401 => return Err(Error::NotSignedIn),
            403 => return Err(Error::AccessDenied),
            404 => return Err(Error::AttachmentUnavailable),
            409 => return Err(Error::AttachmentPending),
            code => return Err(Error::Protocol(format!("download returned HTTP {code}"))),
        }
        let mut data = Vec::new();
        while let Some(chunk) = response.chunk().await? {
            if chunk.len() > file.size as usize - data.len() {
                return Err(Error::Protocol("download exceeds declared size".into()));
            }
            data.extend_from_slice(&chunk);
        }
        if data.len() != file.size as usize {
            return Err(Error::Protocol("incomplete download".into()));
        }
        if options.cache {
            let file = file.clone();
            return actor
                .local(move |db, name| {
                    keep(db, name, &file, &data, false)?;
                    Ok(data)
                })
                .await;
        }
        Ok(data)
    }

    /// Protect files still waiting to be uploaded unless explicitly discarded.
    pub fn evict_attachment(&self, file: &Attachment, discard_pending: bool) -> Result<bool> {
        Ok(self.database().execute(
            "DELETE FROM mofu_files WHERE actor=? AND id=? AND (state<>'unsent' OR ?)",
            params![self.owner(), file.id, discard_pending],
        )? > 0)
    }
}

impl Actor {
    async fn answer(&self, id: &str, state: &'static str, upload: Option<String>) -> Result<()> {
        let id = id.to_string();
        self.local(move |db, name| {
            db.execute(ANSWER, params![name, id, state, upload])?;
            Ok(())
        })
        .await
    }
    pub(super) async fn register_files(&self, only_new: bool) -> Result<bool> {
        let mut visited = false;
        for file in self.local(sending).await? {
            if file.status.rejected.is_some() || (only_new && file.upload.is_some()) {
                continue;
            }
            let id = &file.status.id;
            let attach = pb::Attach {
                id: hex::decode(id)?,
                size: file.status.size,
                media_type: file.media_type,
            };
            let result = self.visit(Some(Outgoing::Attach(attach))).await?;
            visited = true;
            match result.attached.and_then(|a| a.answer) {
                Some(Answer::Stored(true)) => self.answer(id, "stored", None).await?,
                Some(Answer::Upload(u)) if valid_id(&u) => {
                    self.answer(id, "unsent", Some(u)).await?
                }
                Some(Answer::Refused(n)) if n == Refusal::TooLarge as i32 => {
                    self.answer(id, "tooLarge", None).await?
                }
                Some(Answer::Refused(n)) if n == Refusal::Taken as i32 => {
                    self.answer(id, "idTaken", None).await?
                }
                _ => return Err(Error::Protocol("no upload grant. Retry sync".into())),
            }
        }
        Ok(visited)
    }
    async fn send_file(
        &self,
        id: &str,
        upload: &str,
        part: Option<usize>,
        body: Vec<u8>,
    ) -> Result<reqwest::Response> {
        let mut path = vec!["attachments", id, upload];
        let part_number = part.map(|n| n.to_string());
        let (method, media_type) = if let Some(ref n) = part_number {
            path.push(n);
            (Method::PUT, "application/octet-stream")
        } else {
            (Method::POST, "application/json")
        };
        let response = self
            .request(method, &path)
            .await?
            .header("content-type", media_type)
            .body(body)
            .send()
            .await?;
        match response.status().as_u16() {
            204 => Ok(response),
            401 => Err(Error::NotSignedIn),
            403 => Err(Error::AccessDenied),
            400 | 404 | 409 => {
                self.answer(id, "unsent", None).await?;
                Err(Error::Protocol(
                    "upload expired. Retry sync to start it again".into(),
                ))
            }
            code => Err(Error::Protocol(format!(
                "attachment upload returned HTTP {code}"
            ))),
        }
    }
    pub(super) async fn send_files(&self) -> Result<()> {
        for file in self.local(sending).await? {
            let Some(upload) = file.upload else { continue };
            let id = file.status.id;
            if !valid_id(&upload) || !valid_id(&id) {
                return Err(Error::Value("invalid upload path".into()));
            }
            let mut marks = file.marks;
            while marks.len() as u64 * (PART as u64) < file.status.size {
                let part = marks.len() + 1;
                let key = id.clone();
                let bytes=self.local(move |db,name|{
                    let row=db.sql("SELECT bytes FROM mofu_file_chunks WHERE actor=? AND id=? AND part=?",params![name,key,part as i64])?.pop();
                    match row.and_then(|mut r|r.values.pop()){
                        Some(SqlValue::Blob(bytes))=>Ok(bytes),
                        _=>Err(Error::Value("missing attachment part".into()))
                    }
                }).await?;
                let response = self.send_file(&id, &upload, Some(part), bytes).await?;
                let mark = response
                    .headers()
                    .get("etag")
                    .and_then(|v| v.to_str().ok())
                    .filter(|v| !v.is_empty())
                    .ok_or_else(|| Error::Protocol("incomplete upload receipt".into()))?
                    .to_owned();
                let (key, grant, receipt) = (id.clone(), upload.clone(), mark.clone());
                self.local(move |db, name| {
                    db.execute(PROGRESS, params![name, key, grant, part as i64, receipt])?;
                    Ok(())
                })
                .await?;
                marks.push(mark);
            }
            self.send_file(&id, &upload, None, serde_json::to_vec(&marks)?)
                .await?;
            self.answer(&id, "stored", None).await?;
        }
        Ok(())
    }
}
