use super::{err, media_host, prepare, privacy, ProfileRoot, Result, THREADS};
use crate::storage::media;
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use uuid::Uuid;
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Request {
    pub organization: String,
    pub thread: String,
    pub connector: Uuid,
    pub revision: u64,
    pub account: String,
    pub kind: String,
    pub model: String,
    pub prompt: String,
    pub ratio: String,
    pub duration: u32,
    pub resolution: String,
    pub references: Vec<Reference>,
    pub schedule: i64,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Reference {
    pub digest: String,
    pub name: String,
}
impl Request {
    pub fn action(&self) -> &str {
        if self.kind == "audio" {
            "music"
        } else {
            &self.kind
        }
    }
    pub fn source(&self, root: &ProfileRoot) -> Result<Value> {
        let context = json!({"organization":self.organization});
        let item = crate::artifacts::handle(
            &root.0,
            json!({"op":"get","id":self.connector,"context":context}),
        )?;
        let m = &item["bundle"]["manifest"];
        if item["revision"].as_u64() != Some(self.revision)
            || m["provider"] != "generation"
            || !m["actions"].as_array().is_some_and(|a| {
                a.iter()
                    .any(|v| v["id"] == self.action() && v["operation"] == "create")
            })
        {
            return Err("Review the selected generation connector and version again".into());
        }
        let url = url::Url::parse(m["baseUrl"].as_str().ok_or("Invalid service")?).map_err(err)?;
        let dir = root
            .read("organizations")
            .map_err(err)?
            .ok_or("Connect an organization account")?;
        crate::organizations::connector::authorize_reference(
            &dir,
            &self.organization,
            &self.connector.to_string(),
            &url,
            Some(&self.account),
            true,
        )?;
        Ok(m.clone())
    }
    pub fn visible(&self, root: &ProfileRoot, db: &Connection) -> Result<()> {
        let hidden = privacy(root, &self.organization)?;
        let exists: bool = db
            .query_row(
                &format!("SELECT EXISTS(SELECT t.id {THREADS} AND t.id=?3)"),
                params![self.organization, hidden, self.thread],
                |r| r.get(0),
            )
            .map_err(err)?;
        if !exists {
            return Err("Choose a visible conversation in this organization".into());
        }
        Ok(())
    }
    pub fn validate(&self, db: &Connection, manifest: &Value, now: i64) -> Result<()> {
        if !["image", "video", "audio"].contains(&self.kind.as_str())
            || self.prompt.trim().is_empty()
            || self.prompt.chars().count() > 3000
            || self.model.is_empty()
            || self.model.len() > 120
            || !self
                .model
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'.' | b'_'))
            || !["1:1", "4:3", "3:4", "16:9", "9:16"].contains(&self.ratio.as_str())
            || self.schedule > now + 366 * 86400
        {
            return Err("Check model, prompt, aspect ratio and schedule".into());
        }
        if self.kind == "video" {
            let resolutions = if manifest["baseUrl"] == "https://api.minimax.io" {
                ["768P", "2K"]
            } else {
                ["480p", "720p"]
            };
            if !(4..=15).contains(&self.duration)
                || !resolutions.contains(&self.resolution.as_str())
            {
                return Err("Choose the duration and a supported video resolution".into());
            }
        }
        let cap = match self.kind.as_str() {
            "audio" => 0,
            "image" => 1,
            _ => 3,
        };
        if self.references.len() > cap {
            return Err("Too many reference files for this provider".into());
        }
        let mut total = 0;
        let mut seen = std::collections::BTreeSet::new();
        for r in &self.references {
            media::validate_name(&r.name)?;
            let bytes:i64=db.query_row("SELECT size FROM media_objects o JOIN media_links l ON l.digest=o.digest WHERE l.thread=? AND l.name=? AND l.digest=?",params![self.thread,r.name,r.digest],|row|row.get(0)).map_err(|_|"This reference is no longer in the conversation")?;
            if !seen.insert((&r.name, &r.digest))
                || mime(&r.name).is_none_or(|m| self.kind == "image" && !m.starts_with("image/"))
            {
                return Err("Select supported, distinct reference files".into());
            }
            total += bytes;
        }
        if total > 8 * 1024 * 1024 {
            return Err("References must total 8 MB or less".into());
        }
        Ok(())
    }
}
pub(super) fn mime(name: &str) -> Option<&'static str> {
    match name.rsplit('.').next()?.to_ascii_lowercase().as_str() {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "webp" => Some("image/webp"),
        "mp4" => Some("video/mp4"),
        "mp3" => Some("audio/mpeg"),
        "wav" => Some("audio/wav"),
        _ => None,
    }
}
pub(super) fn review(root: &ProfileRoot, input: Value, now: i64) -> Result<Value> {
    crate::artifacts::require_installed(&root.0, &super::spec()?, "Creative studio")?;
    let r: Request = serde_json::from_value(input).map_err(err)?;
    let db = media_host::db(&root.0)?;
    prepare(&db)?;
    r.visible(root, &db)?;
    let m = r.source(root)?;
    r.validate(&db, &m, now)?;
    let id = Uuid::new_v4().to_string();
    db.execute("INSERT INTO creative_jobs(id,thread,org,input,state,due,created) VALUES(?,?,?,?,'draft',?,?)",params![id,r.thread,r.organization,serde_json::to_string(&r).map_err(err)?,r.schedule.max(now),now]).map_err(err)?;
    Ok(json!({"id":id,"service":m["name"],"input":r}))
}
pub(super) fn confirm(root: &ProfileRoot, org: &str, id: &str, now: i64) -> Result<()> {
    let db = media_host::db(&root.0)?;
    prepare(&db)?;
    let body: String = db
        .query_row(
            "SELECT input FROM creative_jobs WHERE id=? AND org=? AND state='draft'",
            params![id, org],
            |r| r.get(0),
        )
        .map_err(|_| "This review is no longer pending")?;
    let r: Request = serde_json::from_str(&body).map_err(err)?;
    r.visible(root, &db)?;
    r.validate(&db, &r.source(root)?, now)?;
    std::fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(root.0.join("creative-queue.enabled"))
        .map_err(err)?;
    if db
        .execute(
            "UPDATE creative_jobs SET state='queued' WHERE id=? AND state='draft'",
            [id],
        )
        .map_err(err)?
        != 1
    {
        return Err("This review is no longer pending".into());
    }
    Ok(())
}
pub(super) fn due(db: &Connection, now: i64) -> Result<Vec<String>> {
    let mut st=db.prepare("SELECT id FROM creative_jobs WHERE (state IN ('queued','polling','saving') AND due<=?) OR state='submitting' ORDER BY due,id LIMIT 8").map_err(err)?;
    let rows = st.query_map([now], |r| r.get(0)).map_err(err)?;
    rows.collect::<rusqlite::Result<_>>().map_err(err)
}
pub(super) fn list(root: &ProfileRoot, org: &str) -> Result<Vec<Value>> {
    let db = media_host::db(&root.0)?;
    prepare(&db)?;
    let hidden = privacy(root, org)?;
    let mut st=db.prepare(&format!("SELECT id,state,due,error,json_extract(input,'$.prompt'),remote,thread FROM creative_jobs WHERE thread IN(SELECT t.id {THREADS}) AND state!='draft' ORDER BY created DESC,rowid DESC LIMIT 150")).map_err(err)?;
    let rows=st.query_map(params![org,hidden],|r|Ok(json!({"id":r.get::<_,String>(0)?,"state":r.get::<_,String>(1)?,"due":r.get::<_,i64>(2)?,"error":r.get::<_,String>(3)?,"prompt":r.get::<_,String>(4)?,"remote":r.get::<_,String>(5)?,"thread":r.get::<_,String>(6)?}))).map_err(err)?;
    rows.collect::<rusqlite::Result<_>>().map_err(err)
}
