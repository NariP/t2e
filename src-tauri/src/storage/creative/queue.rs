use super::transition::{set_state, Change};
use super::{err, media_host, privacy, ProfileRoot, Result, THREADS};
use crate::workspace::transitions::immediate;
use crate::{
    artifacts::engine::{self, Engine},
    storage::media,
};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use uuid::Uuid;
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Request {
    #[serde(alias = "organization")]
    pub org: String,
    #[serde(rename = "sessionId", alias = "thread")]
    pub thread_id: String,
    pub connector: Uuid,
    pub revision: u64,
    #[serde(default)]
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
        engine::action_for(&self.kind)
    }
    pub fn account(&self) -> Option<&str> {
        Some(self.account.as_str()).filter(|id| !id.is_empty())
    }
    fn manifest(&self, root: &ProfileRoot) -> Result<Value> {
        let context = json!({"organization":self.org});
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
        Ok(m.clone())
    }
    pub fn source(&self, root: &ProfileRoot) -> Result<Value> {
        let m = self.manifest(root)?;
        self.authorize(root, &m)?;
        Ok(m)
    }
    fn authorize(&self, root: &ProfileRoot, m: &Value) -> Result<()> {
        let url = url::Url::parse(m["baseUrl"].as_str().ok_or("Invalid service")?).map_err(err)?;
        let dir = root
            .read("organizations")
            .map_err(err)?
            .unwrap_or_else(|| json!({}));
        crate::organizations::connector::authorize_reference(
            &dir,
            &self.org,
            &self.connector.to_string(),
            &url,
            self.account(),
            m["requiresAuth"] == true,
        )?;
        Ok(())
    }
    pub fn visible(&self, root: &ProfileRoot, db: &Connection) -> Result<()> {
        let hidden = privacy(root, &self.org)?;
        let exists: bool = db
            .query_row(
                &format!("SELECT EXISTS(SELECT t.id {THREADS} AND t.id=?3)"),
                params![self.org, hidden, self.thread_id],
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
        let engine = engine_of(manifest)?;
        let make = engine
            .make(&self.kind)
            .ok_or("This service does not make that kind of media")?;
        if make
            .duration
            .is_some_and(|d| !(d.min..=d.max).contains(&i64::from(self.duration)))
            || (!make.resolutions.is_empty() && !make.resolutions.contains(&self.resolution))
        {
            return Err("Choose the duration and a supported video resolution".into());
        }
        if self.references.len() > make.references {
            return Err("Too many reference files for this provider".into());
        }
        let mut total = 0;
        let mut seen = std::collections::BTreeSet::new();
        for r in &self.references {
            media::validate_name(&r.name)?;
            let bytes = media::linked_size(db, &self.thread_id, &r.digest, &r.name)?
                .ok_or("This reference is no longer in the conversation")?;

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
pub(super) fn engine_of(manifest: &Value) -> Result<Engine> {
    engine::for_manifest(manifest).ok_or_else(|| "Unknown generation service".into())
}
pub(super) fn engines(root: &ProfileRoot, org: &str) -> Result<Vec<Value>> {
    privacy(root, org)?;
    let items =
        crate::artifacts::handle(&root.0, json!({"op":"list","context":{"organization":org}}))?;
    let settings = root
        .read("organizations")
        .map_err(err)?
        .unwrap_or_else(|| json!({}));
    let mut found = vec![];
    for item in items.as_array().into_iter().flatten() {
        let manifest = &item["bundle"]["manifest"];
        let Some(engine) = engine::for_manifest(manifest) else {
            continue;
        };
        let id = item["id"].as_str().unwrap_or("");
        let account = crate::organizations::connector::account_choice(&settings, org, id)?
            .and_then(|choice| choice.chosen);
        let mut row = engine.choices();
        row["connector"] = json!(id);
        row["revision"] = item["revision"].clone();
        row["name"] = manifest["name"].clone();
        row["requiresAuth"] = json!(manifest["requiresAuth"] == true);
        row["account"] = json!(account);
        found.push(row);
    }
    Ok(found)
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
    let r: Request = serde_json::from_value(input).map_err(err)?;
    let db = media_host::db(&root.0)?;
    r.visible(root, &db)?;
    let m = r.manifest(root)?;
    let key = if m["requiresAuth"] == true && r.account().is_none() {
        json!({"connectorId":r.connector,"org":r.org,"origin":m["baseUrl"]})
    } else {
        r.authorize(root, &m)?;
        Value::Null
    };
    r.validate(&db, &m, now)?;
    let id = Uuid::new_v4().to_string();
    let input = serde_json::to_string(&r).map_err(err)?;
    immediate(&db, |tx| {
        set_state(
            tx,
            &id,
            Change::Draft {
                thread: &r.thread_id,
                org: &r.org,
                input: &input,
                due: r.schedule.max(now),
                created: now,
            },
        )
    })?;
    let asks = engine_of(&m)?.asks_first();
    Ok(json!({"id":id,"service":m["name"],"input":r,"asksFirst":asks,"key":key}))
}
pub(super) fn checked(root: &ProfileRoot, org: &str, id: &str, now: i64) -> Result<Request> {
    let db = media_host::db(&root.0)?;
    let body: String = db
        .query_row(
            "SELECT input FROM creative_jobs WHERE id=? AND org=? AND state='draft'",
            params![id, org],
            |r| r.get(0),
        )
        .map_err(|_| "This review is no longer pending")?;
    let mut r: Request = serde_json::from_str(&body).map_err(err)?;
    let manifest = r.manifest(root)?;
    if r.account().is_none() && manifest["requiresAuth"] == true {
        let dir = root
            .read("organizations")
            .map_err(err)?
            .unwrap_or_else(|| json!({}));
        r.account =
            crate::organizations::connector::account_choice(&dir, org, &r.connector.to_string())?
                .and_then(|choice| choice.chosen)
                .ok_or(crate::language::Language::read(&root.0).text(
                    "Choose the key to use for the generation service.",
                    "생성 서비스에 사용할 키를 선택해 주세요.",
                ))?;
    }
    r.visible(root, &db)?;
    r.authorize(root, &manifest)?;
    r.validate(&db, &manifest, now)?;
    Ok(r)
}
pub(super) fn confirm(root: &ProfileRoot, org: &str, id: &str, now: i64) -> Result<()> {
    let r = checked(root, org, id, now)?;
    let db = media_host::db(&root.0)?;
    std::fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(root.0.join("creative-queue.enabled"))
        .map_err(err)?;
    let input = serde_json::to_string(&r).map_err(err)?;
    if immediate(&db, |tx| {
        set_state(tx, id, Change::Queue { input: &input, org })
    })? != 1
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
    let hidden = privacy(root, org)?;
    let mut st=db.prepare(&format!("SELECT id,state,due,error,json_extract(input,'$.prompt'),remote,thread_id AS thread FROM creative_jobs WHERE thread_id IN(SELECT t.id {THREADS}) AND state!='draft' ORDER BY created_at DESC,rowid DESC LIMIT 150")).map_err(err)?;
    let rows=st.query_map(params![org,hidden],|r|Ok(json!({"id":r.get::<_,String>(0)?,"state":r.get::<_,String>(1)?,"due":r.get::<_,i64>(2)?,"error":r.get::<_,String>(3)?,"prompt":r.get::<_,String>(4)?,"remote":r.get::<_,String>(5)?,"thread":r.get::<_,String>(6)?}))).map_err(err)?;
    rows.collect::<rusqlite::Result<_>>().map_err(err)
}
