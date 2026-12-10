use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use url::Url;

type Result<T> = std::result::Result<T, String>;
fn error(e: impl std::fmt::Display) -> String {
    e.to_string()
}
#[derive(Clone, Serialize, Deserialize)]
pub struct Track {
    pub id: String,
    pub title: String,
}
pub fn install_schema(db: &Connection) -> Result<()> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS youtube_playlists(id TEXT PRIMARY KEY,org TEXT NOT NULL,profile TEXT,name TEXT NOT NULL,remote TEXT,tracks TEXT NOT NULL);CREATE INDEX IF NOT EXISTS youtube_library_scope ON youtube_playlists(org,profile);").map_err(error)
}
fn valid(id: &str) -> bool {
    id.bytes()
        .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
}
pub fn list(db: &Connection, org: &str, profile: Option<&str>) -> Result<Value> {
    let mut st=db.prepare("SELECT json_object('id',id,'name',name,'remote',remote,'profile',profile,'tracks',json(tracks)) FROM youtube_playlists WHERE org=? AND (profile IS NULL OR profile=?) ORDER BY name,id").map_err(error)?;
    let mut rows = st.query(params![org, profile]).map_err(error)?;
    let mut lists = vec![];
    while let Some(row) = rows.next().map_err(error)? {
        lists.push(
            serde_json::from_str::<Value>(&row.get::<_, String>(0).map_err(error)?)
                .map_err(error)?,
        );
    }
    Ok(Value::Array(lists))
}
pub fn save(
    db: &Connection,
    org: &str,
    profile: Option<&str>,
    id: Option<&str>,
    name: &str,
    remote: Option<&str>,
    tracks: &[Track],
) -> Result<String> {
    if name.trim().is_empty()
        || name.chars().count() > 240
        || tracks.len() > 4096
        || tracks
            .iter()
            .any(|t| t.id.len() != 11 || !valid(&t.id) || t.title.chars().count() > 1000)
        || remote.is_some_and(|id| id.is_empty() || id.len() > 160 || !valid(id))
    {
        return Err("Invalid YouTube playlist or video.".into());
    }
    let raw = serde_json::to_string(tracks).map_err(error)?;
    if let Some(id) = id {
        return db.query_row("UPDATE youtube_playlists SET name=?,remote=?,tracks=? WHERE id=? AND org=? AND (profile IS NULL OR profile=?) RETURNING id",
            params![name.trim(),remote,raw,id,org,profile],|r|r.get(0)).optional().map_err(error)?.ok_or("Playlist unavailable.".into());
    }
    let id = uuid::Uuid::new_v4().to_string();
    db.execute(
        "INSERT INTO youtube_playlists VALUES(?,?,?,?,?,?)",
        params![id, org, profile, name.trim(), remote, raw],
    )
    .map_err(error)?;
    Ok(id)
}
pub fn remove(db: &Connection, org: &str, profile: Option<&str>, id: &str) -> Result<()> {
    let n = db
        .execute(
            "DELETE FROM youtube_playlists WHERE id=? AND org=? AND (profile IS NULL OR profile=?)",
            params![id, org, profile],
        )
        .map_err(error)?;
    if n == 1 {
        Ok(())
    } else {
        Err("Playlist unavailable.".into())
    }
}
pub fn migrate(db: &Connection, org: &str, _old: &str, data: &Value) -> Result<String> {
    let remote = if let Some(input) = data["url"].as_str().filter(|s| !s.trim().is_empty()) {
        let url = Url::parse(input).map_err(error)?;
        if url.scheme() != "https"
            || !matches!(
                url.host_str(),
                Some("www.youtube.com" | "music.youtube.com" | "youtube.com")
            )
            || url.username() != ""
            || url.password().is_some()
            || url.port().is_some()
        {
            return Err("A playlist link does not point to YouTube.".into());
        }
        Some(
            url.query_pairs()
                .find(|(k, _)| k == "list")
                .map(|(_, v)| v.into_owned())
                .ok_or("A playlist link is missing its list ID.")?,
        )
    } else {
        None
    };
    let tracks = match data.get("tracks") {
        Some(v) => serde_json::from_value(v.clone()).map_err(error)?,
        None => Vec::new(),
    };
    save(
        db,
        org,
        None,
        None,
        data["name"].as_str().ok_or("Missing playlist name.")?,
        remote.as_deref(),
        &tracks,
    )
}
