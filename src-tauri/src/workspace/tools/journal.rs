use super::{error, organization, Context, Result, Scope};
use crate::today::open_threads::{self, compact};
use crate::workspace::model::journal;
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::BTreeMap;
const VISIBLE: &str = "org=?1 AND (?2 IS NULL OR project_id IS NULL OR project_id=?2)";
fn project(scope: &Scope) -> Option<&str> {
    scope.project.then_some(scope.space.as_str())
}
fn entry(db: &Connection, org: &str, scope: &Scope, args: &Value) -> Result<(i64, Value)> {
    let id = args["id"]
        .as_i64()
        .or_else(|| args["id"].as_str().and_then(|text| text.parse().ok()))
        .ok_or("id must be the number of an existing record.")?;
    db.query_row(
        &format!("SELECT json_object('kind',kind,'project',project_id,'day',day,'tag',tag,'title',title,'body',body) FROM journal WHERE id=?3 AND {VISIBLE}"),
        params![org, project(scope), id],
        |r| r.get::<_, String>(0),
    )
    .optional()
    .map_err(error)?
    .map(|row| Ok((id, serde_json::from_str(&row).map_err(error)?)))
    .unwrap_or_else(|| Err("No such record in this scope.".into()))
}
fn write(db: &Connection, org: &str, id: Option<i64>, fields: &Value) -> Result<Value> {
    let entry: journal::Entry = serde_json::from_value(json!({
        "body":fields["body"],
        "day":fields["day"],
        "id":id,
        "kind":fields["kind"],
        "org":org,
        "project":fields["project"],
        "source":null,
        "tag":fields["tag"],
        "title":fields["title"],
    }))
    .map_err(|_| "kind, date, title and content are required.".to_owned())?;
    journal::save(db, entry)
}
pub(super) fn list(ctx: &Context, scope: &Scope, args: &Value) -> Result<Value> {
    let org = organization(ctx.root, scope, args)?;
    if args["episodic"] == true {
        let day = args["date"].as_str().ok_or("Choose a journal date.")?;
        let hidden = crate::today::dialogue::privacy(ctx.root, &org)?;
        return synthesize_daily_journal(ctx.db, &org, project(scope), day, &hidden);
    }
    let start = args["start"].as_str().unwrap_or("0000-01-01");
    let end = args["end"].as_str().unwrap_or("9999-12-31");
    let mut stmt = ctx
        .db
        .prepare(&format!("SELECT json_object('id',id,'kind',kind,'date',day,'title',title,'content',body,'topic',tag,'projectId',project_id,'done',json(CASE WHEN evidence<>'' THEN 'true' ELSE 'false' END),'evidence',evidence) FROM journal WHERE {VISIBLE} AND day BETWEEN ?3 AND ?4 ORDER BY day DESC,id DESC LIMIT 200"))
        .map_err(error)?;
    let rows = stmt
        .query_map(params![org, project(scope), start, end], |r| {
            r.get::<_, String>(0)
        })
        .map_err(error)?
        .map(|row| serde_json::from_str::<Value>(&row.map_err(error)?).map_err(error))
        .collect::<Result<Vec<_>>>()?;
    Ok(json!({"records":rows}))
}
pub(super) fn save(ctx: &Context, scope: &Scope, args: &Value) -> Result<Value> {
    if ctx.read_only {
        return Err("This conversation is read-only; it cannot save journal records.".into());
    }
    if !args["id"].is_null() {
        return update(ctx, scope, args);
    }
    let org = organization(ctx.root, scope, args)?;
    let message: Option<i64> = ctx
        .db
        .query_row(
            "SELECT max(id) FROM messages WHERE thread_id=? AND internal=0 AND role='user'",
            [ctx.thread],
            |r| r.get(0),
        )
        .map_err(error)?;
    let key = args["recordKey"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or_else(|| args["title"].as_str().map(str::trim))
        .ok_or("Choose a record key or title.")?;
    let key = json!([org, project(scope), ctx.thread, message, args["kind"], key]).to_string();
    let prior: Option<i64> = ctx
        .db
        .query_row(
            "SELECT entry_id AS entry FROM journal_record_keys WHERE key=?",
            [&key],
            |r| r.get(0),
        )
        .optional()
        .map_err(error)?;
    if let Some(id) = prior {
        let mut fields = args.clone();
        fields["id"] = json!(id);
        return update(ctx, scope, &fields);
    }
    let saved = write(
        ctx.db,
        &org,
        None,
        &json!({
            "body":args["content"].as_str().unwrap_or(""),
            "day":args["date"],
            "kind":args["kind"],
            "project":project(scope),
            "tag":args["topic"].as_str().unwrap_or(""),
            "title":args["title"],
        }),
    )?;
    let id = saved["id"].as_i64().ok_or("Missing journal id.")?;
    ctx.db
        .execute(
            "INSERT INTO journal_record_keys(key,entry_id) VALUES(?,?)",
            params![key, id],
        )
        .map_err(error)?;
    complete(ctx.db, id, &args["kind"], args)?;
    Ok(json!({"id":id,"saved":true}))
}
pub(super) fn update(ctx: &Context, scope: &Scope, args: &Value) -> Result<Value> {
    if ctx.read_only {
        return Err("This conversation is read-only; it cannot update journal records.".into());
    }
    let org = organization(ctx.root, scope, args)?;
    let (id, mut fields) = entry(ctx.db, &org, scope, args)?;
    for (from, to) in [
        ("date", "day"),
        ("title", "title"),
        ("content", "body"),
        ("topic", "tag"),
    ] {
        if args[from].is_string() {
            fields[to] = args[from].clone();
        }
    }
    write(ctx.db, &org, Some(id), &fields)?;
    complete(ctx.db, id, &fields["kind"], args)?;
    Ok(json!({"id":id,"saved":true}))
}
fn complete(db: &Connection, id: i64, kind: &Value, args: &Value) -> Result<()> {
    let done = args["done"]
        .as_bool()
        .or_else(|| args["status"].as_str().map(|status| status == "done"));
    if let Some(done) = done {
        if kind != "todo" && !done {
            return Ok(());
        }
        if kind != "todo" {
            return Err("Only a todo can be marked done.".into());
        }
        let evidence = if done {
            args["evidence"]
                .as_str()
                .map(str::trim)
                .filter(|text| !text.is_empty())
                .ok_or("Completing a todo requires evidence.")?
        } else {
            ""
        };
        db.execute(
            "UPDATE journal SET evidence=? WHERE id=?",
            params![evidence, id],
        )
        .map_err(error)?;
    }
    Ok(())
}
pub(super) fn delete(ctx: &Context, scope: &Scope, args: &Value) -> Result<Value> {
    if ctx.read_only {
        return Err("This conversation is read-only; it cannot delete journal records.".into());
    }
    let org = organization(ctx.root, scope, args)?;
    let (id, _) = entry(ctx.db, &org, scope, args)?;
    ctx.db
        .execute("DELETE FROM journal WHERE id=?", [id])
        .map_err(error)?;
    Ok(json!({"deleted":true,"id":id}))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Episode {
    title: String,
    topic_key: String,
    narrative: String,
    citations: Vec<String>,
    #[serde(rename = "excerpt120")]
    excerpt_120: String,
    org_id: String,
}

const DAILY_NOTES: &str = "
WITH visible_spaces AS (
    SELECT id,kind,name FROM spaces WHERE connected=1 AND org=?1
        AND id NOT IN (SELECT value FROM json_each(?4))
        AND (?2 IS NULL OR id=?2 OR kind='today')
), notes AS (
    SELECT j.id,coalesce(nullif(trim(j.tag),''),j.title) topic,j.title,j.body,j.source_message_id AS source
    FROM journal j WHERE j.org=?1 AND j.day=?3 AND j.kind IN ('memo','journal')
        AND (j.project_id IS NULL OR j.project_id IN (SELECT id FROM visible_spaces WHERE kind='project'))
), runs AS (
    SELECT r.memory_id AS memory,r.request,m.space_id AS space,m.body,s.name
    FROM automatic_run_records r JOIN memories m ON m.id=r.memory_id
    JOIN visible_spaces s ON s.id=m.space_id
    WHERE r.created_at>=unixepoch(?3,'utc') AND r.created_at<unixepoch(?3,'+1 day','utc') AND m.archived=0
        AND (m.org='' OR m.org=?1) AND m.scope_kind='project'
), turns AS (
    SELECT m.id,m.thread_id AS thread,m.request FROM proposal_activity a JOIN messages m ON m.id=a.message_id
    WHERE a.at>=unixepoch(?3,'utc') AND a.at<unixepoch(?3,'+1 day','utc')
    UNION
    SELECT m.id,m.thread_id,m.request FROM today_briefing_messages a JOIN messages m ON m.id=a.message_id
    WHERE a.at>=unixepoch(?3,'utc') AND a.at<unixepoch(?3,'+1 day','utc')
    UNION
    SELECT m.id,m.thread_id,m.request FROM runs r JOIN threads t ON t.space_id=r.space
        JOIN messages m ON m.thread_id=t.id AND m.request=r.request
), conversation AS (
    SELECT m.id,t.title topic,m.body FROM turns a JOIN threads t ON t.id=a.thread
    JOIN visible_spaces s ON s.id=t.space_id
    JOIN messages m ON m.thread_id=t.id AND (m.id=a.id OR m.request=a.request)
    WHERE t.archived=0 AND m.internal=0 AND m.role IN ('user','assistant') AND (?2 IS NULL OR s.id=?2)
        AND NOT EXISTS(SELECT 1 FROM notes n WHERE n.source=m.id)
    GROUP BY m.id
), entries AS (
    SELECT n.topic,n.title,n.body,n.id journal_id,n.source message_id,m.body message_body
    FROM notes n LEFT JOIN messages m ON m.id=n.source
    LEFT JOIN threads t ON t.id=m.thread_id LEFT JOIN visible_spaces s ON s.id=t.space_id
    WHERE n.source IS NULL OR (s.id IS NOT NULL AND t.archived=0 AND m.internal=0 AND m.role IN ('user','assistant'))
    UNION ALL
    SELECT topic,'','',NULL,id,body FROM conversation
)
SELECT topic,title,body,message_id,message_body,0 origin,journal_id ordinal FROM entries
UNION ALL
SELECT e.topic,e.title,m.body,e.message_id,NULL,1,m.id FROM entries e
    JOIN memories m ON m.source_ref='msg:#'||e.message_id OR m.source_ref='journal:'||e.journal_id
    JOIN spaces s ON s.id=m.space_id
    WHERE m.archived=0 AND coalesce(nullif(m.org,''),s.org)=?1
        AND (m.scope_kind!='personal' OR ?1='personal')
        AND (s.id IN (SELECT id FROM visible_spaces) OR (s.id='today' AND s.connected=1))
        AND (m.scope_kind!='project' OR s.kind='project')
UNION ALL
SELECT name,name,body,NULL,NULL,2,memory FROM runs
ORDER BY origin,ordinal,message_id";

fn synthesize_daily_journal(
    db: &Connection,
    org: &str,
    project: Option<&str>,
    day: &str,
    hidden: &[String],
) -> Result<Value> {
    if day.len() != 10 || chrono::NaiveDate::parse_from_str(day, "%Y-%m-%d").is_err() {
        return Err("Choose a valid journal date.".into());
    }
    let now = crate::clock::local_now(db);
    let mut open = open_threads::scoped(db, org, hidden, now.timestamp())?;
    open.retain(|item| {
        project.is_none() || item.project_id.is_none() || item.project_id.as_deref() == project
    });
    let mut stmt = db.prepare(DAILY_NOTES).map_err(error)?;
    let mut rows = stmt
        .query(params![org, project, day, json!(hidden).to_string()])
        .map_err(error)?;
    let mut episodes = BTreeMap::new();
    while let Some(row) = rows.next().map_err(error)? {
        let topic = compact(&row.get::<_, String>(0).map_err(error)?, 120);
        let title = row.get::<_, String>(1).map_err(error)?;
        let note = row.get::<_, String>(2).map_err(error)?;
        let source = row.get::<_, Option<i64>>(3).map_err(error)?;
        let message = row.get::<_, Option<String>>(4).map_err(error)?;
        let episode = episodes
            .entry(topic.to_lowercase())
            .or_insert_with_key(|key| Episode {
                title: topic,
                topic_key: key.clone(),
                org_id: org.to_owned(),
                narrative: String::new(),
                citations: vec![],
                excerpt_120: String::new(),
            });
        let citation = source.map(|id| format!("[#{id}]")).unwrap_or_default();
        let fresh = !citation.is_empty() && !episode.citations.contains(&citation);
        if fresh {
            episode.citations.push(citation.clone());
        }
        let mut parts = vec![];
        if row.get::<_, i64>(5).map_err(error)? == 0 && !title.is_empty() {
            parts.push(compact(&title, 120));
        }
        if !note.trim().is_empty() {
            parts.push(compact(&note, 480));
        }
        if fresh {
            if let Some(message) = message {
                parts.push(compact(&message, 240));
            }
        }
        if !parts.is_empty() {
            if !citation.is_empty() {
                parts.push(citation);
            }
            let line = parts.join(" ");
            if !episode.narrative.lines().any(|old| old == line) {
                if !episode.narrative.is_empty() {
                    episode.narrative.push('\n');
                }
                episode.narrative.push_str(&line);
            }
        }
    }
    let mut body = String::new();
    let mut episodes: Vec<_> = episodes.into_values().collect();
    for episode in &mut episodes {
        episode.excerpt_120 = compact(&episode.narrative, 120);
        body.push_str(&format!("## {}\n{}\n\n", episode.title, episode.narrative));
    }
    body.push_str(&open_threads::render_open_threads_snapshot(&open, now));
    Ok(json!({"date":day,"records":[],"episodes":episodes,"body":body}))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::workspace::{model::database, tools};

    #[test]
    fn daily_episodes_group_scoped_notes_with_verified_citations_and_a_trailing_snapshot() {
        let dir = tempfile::tempdir().unwrap();
        let db = database(dir.path()).unwrap();
        db.execute_batch("INSERT INTO spaces(id,kind,name,org) VALUES
            ('p','project','P','a'),('q','project','Q','a'),('b','project','B','b'),('priv','project','Private','personal');
            INSERT INTO threads(id,space_id,title) VALUES('t','p','Demo'),('foreign','b','Foreign'),('self','priv','Private');
            INSERT INTO messages(id,thread_id,role,body) VALUES(7,'t','user','Run demo'),(8,'foreign','user','Foreign');
            INSERT INTO journal(id,kind,org,project_id,day,tag,title,body,source_message_id,evidence) VALUES
            (1,'journal','a','p','2026-01-01',' Demo ','Setup','First',7,''),
            (2,'memo','a','p','2026-01-01','demo','Review','Second',7,''),
            (3,'memo','a','p','2026-01-01','ops','Ops','Observe',NULL,''),
            (4,'memo','a','q','2026-01-01','ops','Sibling','',NULL,''),
            (5,'memo','b','b','2026-01-01','demo','Foreign','',8,''),
            (6,'memo','personal','priv','2026-01-01','demo','Private','',NULL,''),
            (7,'memo','a','p','2026-01-02','demo','Tomorrow','',NULL,''),
            (8,'todo','a','p','2026-01-01','','Pending','',NULL,''),
            (9,'todo','a','p','2026-01-01','','Closed','',NULL,'Done'),
            (10,'todo','a','q','2026-01-01','','Unrelated','',NULL,'');
            INSERT INTO memories(space_id,category,org,body,source_ref) VALUES
            ('p','decision','a','Ship it','msg:#7'),('b','note','b','Foreign','msg:#7'),
            ('p','note','a','Invalid','msg:#8');").unwrap();
        db.execute(
            "UPDATE journal SET body=body||? WHERE id=1",
            ["테".repeat(180)],
        )
        .unwrap();
        let opts =
            serde_json::from_value(json!({"runner":"claude","model":"","effort":null})).unwrap();
        let daily = |thread| {
            tools::call(
                &Context {
                    db: &db,
                    root: dir.path(),
                    thread,
                    options: &opts,
                    notify: &|_| {},
                    read_only: true,
                },
                "journal_list",
                &json!({"date":"2026-01-01","episodic":true}),
            )
        };
        let out = daily("t");
        let episodes = out["episodes"].as_array().expect("episode index");
        assert_eq!(episodes.len(), 2);
        let demo = &episodes[0];
        assert_eq!(demo["topicKey"], "demo");
        assert_eq!(demo["orgId"], "a");
        assert_eq!(demo["citations"], json!(["[#7]"]));
        assert_eq!(demo["excerpt120"].as_str().unwrap().chars().count(), 120);
        let narrative = demo["narrative"].as_str().unwrap();
        for term in ["First", "Second", "Run demo", "Ship it", "[#7]"] {
            assert!(narrative.contains(term), "{narrative}");
        }
        let body = out["body"].as_str().unwrap();
        assert!(body
            .split_once("## Open threads")
            .unwrap()
            .1
            .contains("Pending"));
        for term in [
            "Foreign",
            "Private",
            "Sibling",
            "Unrelated",
            "Invalid",
            "Tomorrow",
            "Closed",
        ] {
            assert!(!out.to_string().contains(term), "{term}");
        }
        let private = daily("self");
        assert_eq!(private["episodes"][0]["orgId"], "personal");
        assert!(private["body"].as_str().unwrap().contains("Private"));
        assert!(!private.to_string().contains("Run demo"));
    }

    #[test]
    fn daily_episodes_use_dated_conversation_and_run_notes_without_manual_entries() {
        use chrono::TimeZone;
        let dir = tempfile::tempdir().unwrap();
        let db = crate::workspace::model::database(dir.path()).unwrap();
        let at = chrono::Local
            .with_ymd_and_hms(2026, 1, 1, 12, 0, 0)
            .unwrap()
            .timestamp();
        db.execute_batch("INSERT INTO spaces(id,kind,name,org) VALUES('p','project','Demo','a');
        INSERT INTO threads(id,space_id,title) VALUES('t','p','Demo');
        INSERT INTO messages(id,thread_id,role,body,request) VALUES(1,'t','user','Question','r'),(2,'t','assistant','Answer','r');
        INSERT INTO memories(id,space_id,category,body) VALUES(1,'p','run','Outcome');").unwrap();
        db.execute(
            "INSERT INTO proposal_activity(message_id,at) VALUES(1,?)",
            [at],
        )
        .unwrap();
        db.execute("INSERT INTO automatic_run_records(memory_id,origin,request,created_at) VALUES(1,'automatic','r',?)",[at]).unwrap();
        let options =
            serde_json::from_value(json!({"runner":"claude","model":"","effort":null})).unwrap();
        let read = |date: &str| {
            tools::call(
                &Context {
                    db: &db,
                    root: dir.path(),
                    thread: "t",
                    options: &options,
                    notify: &|_| {},
                    read_only: true,
                },
                "journal_list",
                &json!({"date":date,"episodic":true}),
            )
        };
        let episode = &read("2026-01-01")["episodes"][0];
        assert_eq!(episode["citations"], json!(["[#1]", "[#2]"]));
        for text in ["Question", "Answer", "Outcome"] {
            assert!(episode["narrative"].as_str().unwrap().contains(text));
        }
        assert_eq!(read("2026-01-02")["episodes"], json!([]));
        assert!(read("2026-02-31")["error"].is_string());
    }

    #[test]
    fn journal_includes_the_actual_today_dialogue_without_guessing_dates_for_old_messages() {
        use crate::today::dialogue::{respond, Kind, Request};
        let dir = tempfile::tempdir().unwrap();
        let mut db = crate::workspace::model::database(dir.path()).unwrap();
        db.execute_batch(
            "INSERT INTO spaces(id,kind,name,org) VALUES('ta','today','Today','a');
        INSERT INTO threads(id,space_id,title) VALUES('t','ta','Morning');
        INSERT INTO messages(thread_id,role,body) VALUES('t','user','Undated');",
        )
        .unwrap();
        let request = Request {
            thread: "t".into(),
            organization: "a".into(),
            request: "brief".into(),
            kind: Kind::Briefing,
            language: "en".into(),
            text: "What is due?".into(),
        };
        respond(&mut db, &request, &[], |_| Ok("Review the demo".into())).unwrap();
        let day: String = db
            .query_row(
                "SELECT date(max(at),'unixepoch','localtime') FROM today_briefing_messages",
                [],
                |row| row.get(0),
            )
            .unwrap();
        let out = synthesize_daily_journal(&db, "a", None, &day, &[]).unwrap();
        assert_eq!(out["episodes"][0]["citations"], json!(["[#2]", "[#3]"]));
        assert!(out.to_string().contains("Review the demo"));
        assert!(!out.to_string().contains("Undated"));
    }
}
