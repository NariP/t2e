use crate::workspace::model::journal;
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use uuid::Uuid;
mod normalize;
mod telegram;
mod watches;
use normalize::normalize;
pub type Result<T> = std::result::Result<T, String>;
fn error(e: impl std::fmt::Display) -> String {
    e.to_string()
}
fn text(s: &str, max: usize) -> Result<&str> {
    if s.trim().is_empty() || s.chars().count() > max {
        Err("Required value missing or too long".into())
    } else {
        Ok(s.trim())
    }
}
pub fn setup(db: &Connection) -> Result<()> {
    super::calendar::setup(db).map_err(error)?;
    db.execute_batch(watches::SCHEMA).map_err(error)?;
    db.execute_batch("CREATE TABLE IF NOT EXISTS inbox_sources(id TEXT PRIMARY KEY,org TEXT NOT NULL,name TEXT NOT NULL,config TEXT NOT NULL);
 CREATE INDEX IF NOT EXISTS inbox_sources_by_org ON inbox_sources(org,id);
 CREATE TABLE IF NOT EXISTS inbox_partial(source TEXT PRIMARY KEY REFERENCES inbox_sources(id) ON DELETE CASCADE);
 CREATE TABLE IF NOT EXISTS notices(id INTEGER PRIMARY KEY,source TEXT NOT NULL REFERENCES inbox_sources(id) ON DELETE CASCADE,external TEXT NOT NULL,sender TEXT NOT NULL,title TEXT NOT NULL,body TEXT NOT NULL,place TEXT NOT NULL,reply_target TEXT NOT NULL,attention INTEGER NOT NULL,important INTEGER NOT NULL,unread INTEGER NOT NULL DEFAULT 1,level INTEGER,reacted INTEGER,todo INTEGER REFERENCES journal(id) ON DELETE SET NULL,UNIQUE(source,external));
 CREATE TABLE IF NOT EXISTS inbox_archived(notice INTEGER PRIMARY KEY REFERENCES notices(id) ON DELETE CASCADE);
 CREATE TABLE IF NOT EXISTS inbox_paused(source TEXT PRIMARY KEY REFERENCES inbox_sources(id) ON DELETE CASCADE);
 CREATE INDEX IF NOT EXISTS inbox_feedback ON notices(source,place,sender,reacted);
 CREATE TABLE IF NOT EXISTS inbox_rules(id INTEGER PRIMARY KEY,org TEXT NOT NULL,field TEXT NOT NULL,term TEXT NOT NULL,label TEXT NOT NULL,UNIQUE(org,field,term));
 CREATE TABLE IF NOT EXISTS inbox_error_members(source TEXT NOT NULL REFERENCES inbox_sources(id) ON DELETE CASCADE,peer TEXT NOT NULL,message INTEGER NOT NULL,group_id TEXT NOT NULL,PRIMARY KEY(source,peer,message));
 CREATE INDEX IF NOT EXISTS inbox_errors_group ON inbox_error_members(source,group_id);
 CREATE TABLE IF NOT EXISTS inbox_background(org TEXT PRIMARY KEY);
 CREATE TABLE IF NOT EXISTS inbox_poll(source TEXT PRIMARY KEY REFERENCES inbox_sources(id) ON DELETE CASCADE,attempted INTEGER NOT NULL,next_attempt INTEGER NOT NULL,failures INTEGER NOT NULL DEFAULT 0);
 CREATE TABLE IF NOT EXISTS inbox_replies(ticket TEXT PRIMARY KEY,notice INTEGER NOT NULL REFERENCES notices(id) ON DELETE CASCADE,body TEXT NOT NULL,phase TEXT NOT NULL,source_config TEXT NOT NULL,reviewed_target TEXT NOT NULL,UNIQUE(notice,body));").map_err(error)?;
    for (column, kind) in [("at", "INTEGER"), ("url", "TEXT")] {
        let present: bool = db
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM pragma_table_info('notices') WHERE name=?)",
                [column],
                |r| r.get(0),
            )
            .map_err(error)?;
        if !present {
            match db.execute_batch(&format!("ALTER TABLE notices ADD COLUMN {column} {kind}")) {
                Err(e) if !e.to_string().contains("duplicate column") => return Err(error(e)),
                _ => (),
            }
        }
    }
    Ok(())
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Source {
    pub name: String,
    pub service: String,
    pub connector: String,
    pub revision: u64,
    pub read_action: String,
    pub reply_action: Option<String>,
    pub account: Option<String>,
    pub target: String,
    pub place: String,
}
#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum Action {
    SaveSource {
        organization: String,
        #[serde(flatten)]
        source: Source,
    },
    Sources {
        organization: String,
    },
    RemoveSource {
        organization: String,
        id: String,
    },
    List {
        organization: String,
        search: String,
        unread: bool,
        include_hidden: bool,
        offset: u32,
    },
    CalendarAgenda {
        organizations: Vec<String>,
    },
    Summary {
        organization: String,
    },
    SaveWatch {
        organization: String,
        bot: String,
        source: String,
        sender: String,
        subject: String,
        important_only: bool,
    },
    Watches {
        organization: String,
        bot: String,
    },
    Watched {
        organization: String,
        bot: String,
    },
    RemoveWatch {
        organization: String,
        bot: String,
        id: i64,
    },
    Handoff {
        organization: String,
        bot: String,
        notice: i64,
        language: String,
    },
    Rule {
        organization: String,
        field: String,
        term: String,
        label: String,
    },
    Rules {
        organization: String,
    },
    DeleteRule {
        organization: String,
        id: i64,
    },
    Mark {
        organization: String,
        id: i64,
        action: String,
    },
    SourceEnabled {
        organization: String,
        id: String,
        enabled: bool,
    },
    TodoLookup {
        organization: String,
        id: i64,
    },
    Service {
        organization: String,
        id: i64,
    },
    Todo {
        title: Option<String>,
        body: Option<String>,
        organization: String,
        id: i64,
        day: String,
    },
    DraftReply {
        organization: String,
        id: i64,
        text: String,
    },
    CancelReply {
        organization: String,
        ticket: String,
    },
}
fn rows(db: &Connection, sql: &str, args: impl rusqlite::Params) -> Result<Value> {
    let mut stmt = db.prepare(sql).map_err(error)?;
    let items = stmt
        .query_map(args, |r| r.get::<_, String>(0))
        .map_err(error)?;
    let mut values = Vec::new();
    for row in items {
        values.push(serde_json::from_str::<Value>(&row.map_err(error)?).map_err(error)?);
    }
    Ok(Value::Array(values))
}
pub fn source(db: &Connection, org: &str, id: &str) -> Result<Source> {
    let s: String = db
        .query_row(
            "SELECT config FROM inbox_sources WHERE id=? AND org=?",
            params![id, org],
            |r| r.get(0),
        )
        .optional()
        .map_err(error)?
        .ok_or("Notification source is unavailable in this organization")?;
    serde_json::from_str(&s).map_err(error)
}
fn validate_source(s: &Source) -> Result<()> {
    text(&s.name, 160)?;
    text(&s.read_action, 120)?;
    Uuid::parse_str(&s.connector).map_err(|_| "Invalid connector ID")?;
    if ![
        "slack", "notion", "figma", "gmail", "telegram", "calendar", "generic",
    ]
    .contains(&s.service.as_str())
        || s.revision == 0
    {
        return Err("Unknown source or revision".into());
    }
    if s.target.len() > 350 || s.place.len() > 300 {
        return Err("Source target is too long".into());
    }
    if s.service == "slack" && s.target.chars().any(char::is_whitespace) {
        return Err("Choose the Slack channel".into());
    }
    if s.service == "notion" && Uuid::parse_str(&s.target).is_err() {
        return Err("Enter a valid Notion page or block ID".into());
    }
    if s.service == "figma"
        && (s.target.is_empty()
            || !s
                .target
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_')))
    {
        return Err("Enter a Figma file key".into());
    }
    if s.service == "calendar" && (s.read_action != "today" || s.reply_action.is_some()) {
        return Err("Calendar notifications require the read-only today action.".into());
    }
    if s.service == "telegram" && s.reply_action.is_some() {
        return Err("Telegram is a read-only notification source".into());
    }
    if let Some(action) = &s.reply_action {
        text(action, 120)?;
        if *action == s.read_action {
            return Err("Read and reply must use different actions".into());
        }
    }
    if let Some(account) = &s.account {
        text(account, 256)?;
    }
    Ok(())
}
pub fn connector_call(
    org: &str,
    src: &Source,
    action: &str,
    ticket: &str,
    body: Option<Value>,
) -> Value {
    json!({"id":src.connector,"revision":src.revision,"action":action,"requestId":ticket,"context":{"organization":org},"mode":"ask","confirmed":true,"account":src.account,"body":body})
}
pub fn ingest_on(
    db: &mut Connection,
    org: &str,
    id: &str,
    data: &Value,
    day: chrono::NaiveDate,
) -> Result<usize> {
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(error)?;
    let src = source(&tx, org, id)?;
    let events = if src.service == "telegram" {
        telegram::unread(&tx, id, data)?
    } else {
        normalize(&src, data)?
    };
    if src.service == "slack" && data["partialSearch"] == true {
        tx.execute(
            "INSERT OR IGNORE INTO inbox_partial(source) VALUES(?)",
            [id],
        )
        .map_err(error)?;
    } else {
        tx.execute("DELETE FROM inbox_partial WHERE source=?", [id])
            .map_err(error)?;
    }
    let snapshot = (src.service == "calendar").then(|| day.to_string());
    if snapshot.is_some() {
        tx.execute("DELETE FROM inbox_calendar_snapshot WHERE notice IN (SELECT id FROM notices WHERE source=?)",[id]).map_err(error)?;
    }
    if snapshot.is_some() {
        super::calendar::status(&tx, id, day, true)?;
    }
    let mut n = 0;
    for e in events {
        n+=tx.execute("INSERT INTO notices(source,external,sender,title,body,place,reply_target,attention,important,at,url) VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(source,external) DO UPDATE SET unread=CASE WHEN notices.body!=excluded.body OR notices.title!=excluded.title THEN 1 ELSE notices.unread END,sender=excluded.sender,title=excluded.title,body=excluded.body,place=excluded.place,reply_target=excluded.reply_target,attention=excluded.attention,important=excluded.important,at=coalesce(excluded.at,notices.at),url=coalesce(excluded.url,notices.url)",params![id,e.id,e.sender,e.title,e.body,e.place,e.target,e.attention,e.important,e.at,e.url]).map_err(error)?;
        if let Some(day) = &snapshot {
            tx.execute("INSERT OR REPLACE INTO inbox_calendar_snapshot(notice,day,starts) SELECT id,?1,?4 FROM notices WHERE source=?2 AND external=?3",params![day,id,e.id,e.starts]).map_err(error)?;
        }
    }
    tx.commit().map_err(error)?;
    Ok(n)
}
const CLASSIFIED: &str = "WITH stats AS (
 SELECT n.source,n.place,n.sender,cast(round(15*(avg(n.level)-1)) AS INTEGER) adjustment FROM notices n JOIN inbox_sources s ON s.id=n.source WHERE s.org=?1 AND n.reacted>=unixepoch()-2592000 AND n.level IS NOT NULL GROUP BY n.source,n.place,n.sender HAVING count(*)>=5
), channel_stats AS (
 SELECT n.source,n.place,cast(round(15*(avg(n.level)-1)) AS INTEGER) adjustment FROM notices n JOIN inbox_sources s ON s.id=n.source WHERE s.org=?1 AND n.reacted>=unixepoch()-2592000 AND n.level IS NOT NULL GROUP BY n.source,n.place HAVING count(*)>=5
), scored AS (
 SELECT n.*,s.org,s.name AS source_name,json_extract(s.config,'$.replyAction') AS reply_action,coalesce(f.adjustment,ch.adjustment,0) adjustment,
  EXISTS(SELECT 1 FROM spaces p WHERE p.kind='project' AND p.org=s.org AND p.connected=1 AND instr(lower(n.title||' '||n.body),lower(p.name))>0) project_match,
 (SELECT r.label FROM inbox_rules r WHERE r.org=s.org AND instr(lower(CASE r.field WHEN 'subject' THEN n.title WHEN 'sender' THEN n.sender WHEN 'place' THEN n.place ELSE n.body END),lower(r.term))>0 ORDER BY r.id DESC LIMIT 1) policy
 FROM notices n JOIN inbox_sources s ON s.id=n.source LEFT JOIN stats f ON f.source=n.source AND f.place=n.place AND f.sender=n.sender LEFT JOIN channel_stats ch ON ch.source=n.source AND ch.place=n.place WHERE s.org=?1 AND (json_extract(s.config,'$.service')!='calendar' OR EXISTS(SELECT 1 FROM inbox_calendar_snapshot cs JOIN inbox_calendar_runs r ON r.source=n.source AND r.ok=1 AND r.day=cs.day WHERE cs.notice=n.id AND cs.day=date('now','localtime'))) AND (?2='' OR instr(lower(n.title||' '||n.body||' '||n.sender||' '||n.place),lower(?2))>0) AND (?3=0 OR n.unread=1)
), classified AS (
 SELECT *, min(100,CASE WHEN important THEN 75 ELSE 47 END + 20*project_match + adjustment) score,
 coalesce(policy,CASE WHEN attention THEN 'reply' WHEN (CASE WHEN important THEN 75 ELSE 47 END + 20*project_match + adjustment)>=60 THEN 'important' ELSE 'normal' END) bucket FROM scored
)";
const LIST: &str = "SELECT json_object('id',id,'source',source,'sourceName',source_name,'archived',json(CASE WHEN EXISTS(SELECT 1 FROM inbox_archived a WHERE a.notice=classified.id) THEN 'true' ELSE 'false' END),'sender',sender,'title',title,'body',body,'place',place,'timestamp',at,'url',url,'bucket',bucket,'score',score,'adjustment',adjustment,'projectMatch',json(CASE WHEN project_match THEN 'true' ELSE 'false' END),'unread',json(CASE WHEN unread THEN 'true' ELSE 'false' END),'todo',todo,'canReply',json(CASE WHEN reply_action IS NOT NULL AND reply_target!='' THEN 'true' ELSE 'false' END),'replyState',(SELECT phase FROM inbox_replies WHERE notice=classified.id ORDER BY rowid DESC LIMIT 1)) FROM classified WHERE (?4 OR bucket!='hide') ORDER BY CASE bucket WHEN 'reply' THEN 0 WHEN 'important' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END,score DESC,id DESC LIMIT 100 OFFSET ?5";
fn notice(db: &Connection, org: &str, id: i64) -> Result<(String, String, String, String)> {
    db.query_row("SELECT n.source,n.title,n.body,n.reply_target FROM notices n JOIN inbox_sources s ON s.id=n.source WHERE n.id=?2 AND s.org=?1",params![org,id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?))).optional().map_err(error)?.ok_or_else(||"Notification is unavailable in this organization".into())
}
pub(crate) fn notice_page(
    db: &Connection,
    org: &str,
    search: &str,
    unread: bool,
    include_hidden: bool,
    offset: i64,
) -> Result<Value> {
    rows(
        db,
        &format!("{CLASSIFIED} {LIST}"),
        params![org, search, unread, include_hidden, offset],
    )
}
pub(crate) fn mark_notice(db: &Connection, org: &str, id: i64, action: &str) -> Result<()> {
    notice(db, org, id)?;
    match action {
        "archive" => {
            db.execute("INSERT OR IGNORE INTO inbox_archived VALUES(?)", [id])
                .map_err(error)?;
        }
        "restore" => {
            db.execute("DELETE FROM inbox_archived WHERE notice=?", [id])
                .map_err(error)?;
        }
        "read" | "skip" => {
            db.execute("UPDATE notices SET unread=0,level=max(coalesce(level,0),?2),reacted=unixepoch() WHERE id=?1",params![id,if action=="read"{1}else{0}]).map_err(error)?;
        }
        "unread" => {
            db.execute("UPDATE notices SET unread=1 WHERE id=?", [id])
                .map_err(error)?;
        }
        _ => return Err("Unknown notification action".into()),
    }
    Ok(())
}
pub fn dispatch(db: &mut Connection, action: Action) -> Result<Value> {
    match action {
        Action::List {
            organization,
            search,
            unread,
            include_hidden,
            offset,
        } => {
            return notice_page(
                db,
                &organization,
                &search,
                unread,
                include_hidden,
                offset.into(),
            );
        }
        Action::Watches { organization, bot } => return watches::rules(db, &organization, &bot),
        Action::Watched { organization, bot } => return watches::list(db, &organization, &bot),
        Action::CalendarAgenda { organizations } => {
            return super::calendar::agenda(db, &organizations)
        }
        Action::Summary { organization } => {
            let page = ", ranked AS (
                SELECT id,title,bucket,count(*) OVER(PARTITION BY bucket) total,
                       row_number() OVER(PARTITION BY bucket ORDER BY score DESC,id DESC) position
                FROM classified WHERE bucket!='hide' AND source NOT IN (SELECT id FROM inbox_sources WHERE org=?1 AND json_extract(config,'$.service')='calendar')
            ) SELECT json_object('id',id,'title',title,'bucket',bucket,'count',total)
              FROM ranked WHERE position<=3 ORDER BY bucket,position";
            return rows(
                db,
                &format!("{CLASSIFIED}{page}"),
                params![organization, "", true],
            );
        }
        Action::Sources { organization } => {
            return rows(db,"SELECT json_patch(config,json_object('id',id,'enabled',json(CASE WHEN EXISTS(SELECT 1 FROM inbox_paused p WHERE p.source=inbox_sources.id) THEN 'false' ELSE 'true' END),'lastChecked',(SELECT datetime(attempted,'unixepoch') FROM inbox_poll p WHERE p.source=inbox_sources.id),'partialSearch',json(CASE WHEN EXISTS (SELECT 1 FROM inbox_partial WHERE source=id) THEN 'true' ELSE 'false' END))) FROM inbox_sources WHERE org=? ORDER BY name,id",[organization]);
        }
        Action::Rules { organization } => {
            return rows(db,"SELECT json_object('id',id,'field',field,'term',term,'label',label) FROM inbox_rules WHERE org=? ORDER BY id DESC",[organization]);
        }
        _ => {}
    }
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(error)?;
    let result = match action {
        Action::SaveSource {
            organization,
            source: s,
        } => {
            text(&organization, 256)?;
            validate_source(&s)?;
            let config = serde_json::to_string(&s).map_err(error)?;
            let prior: Option<String> = tx
                .query_row(
                    "SELECT id FROM inbox_sources WHERE org=? AND config=?",
                    params![organization, config],
                    |r| r.get(0),
                )
                .optional()
                .map_err(error)?;
            let id = prior.unwrap_or_else(|| Uuid::new_v4().to_string());
            tx.execute(
                "INSERT OR IGNORE INTO inbox_sources VALUES(?,?,?,?)",
                params![id, organization, s.name, config],
            )
            .map_err(error)?;
            json!({"id":id})
        }
        Action::SaveWatch {
            organization,
            bot,
            source,
            sender,
            subject,
            important_only,
        } => watches::save(
            &tx,
            &organization,
            &bot,
            &source,
            &sender,
            &subject,
            important_only,
        )?,
        Action::RemoveWatch {
            organization,
            bot,
            id,
        } => watches::remove(&tx, &organization, &bot, id)?,
        Action::Handoff {
            organization,
            bot,
            notice,
            language,
        } => watches::handoff(&tx, &organization, &bot, notice, &language)?,
        Action::RemoveSource { organization, id } => {
            source(&tx, &organization, &id)?;
            tx.execute(
                "DELETE FROM inbox_sources WHERE id=? AND org=?",
                params![id, organization],
            )
            .map_err(error)?;
            Value::Null
        }
        Action::Rule {
            organization,
            field,
            term,
            label,
        } => {
            text(&organization, 256)?;
            let term = text(&term, 256)?;
            if !["subject", "body", "sender", "place"].contains(&field.as_str())
                || !["important", "normal", "hide", "reply"].contains(&label.as_str())
            {
                return Err("Unsupported notification rule".into());
            }
            tx.execute(
                "DELETE FROM inbox_rules WHERE org=? AND field=? AND term=?",
                params![organization, field, term],
            )
            .map_err(error)?;
            tx.execute(
                "INSERT INTO inbox_rules(org,field,term,label) VALUES(?,?,?,?)",
                params![organization, field, term, label],
            )
            .map_err(error)?;
            Value::Null
        }
        Action::DeleteRule { organization, id } => {
            tx.execute(
                "DELETE FROM inbox_rules WHERE org=? AND id=?",
                params![organization, id],
            )
            .map_err(error)?;
            Value::Null
        }
        Action::Mark {
            organization,
            id,
            action,
        } => {
            mark_notice(&tx, &organization, id, &action)?;
            Value::Null
        }
        Action::SourceEnabled {
            organization,
            id,
            enabled,
        } => {
            source(&tx, &organization, &id)?;
            if enabled {
                tx.execute("DELETE FROM inbox_paused WHERE source=?", [id])
            } else {
                tx.execute("INSERT OR IGNORE INTO inbox_paused VALUES(?)", [id])
            }
            .map_err(error)?;
            Value::Null
        }
        Action::Service { organization, id } => {
            let (source_id, _, _, _) = notice(&tx, &organization, id)?;
            json!(source(&tx, &organization, &source_id)?.service)
        }
        Action::TodoLookup { organization, id } => {
            notice(&tx, &organization, id)?;
            tx.query_row("SELECT j.id,j.title,j.day,j.body FROM notices n JOIN journal j ON n.todo=j.id WHERE n.id=?",[id],|r|Ok(json!({"id":r.get::<_,i64>(0)?.to_string(),"title":r.get::<_,String>(1)?,"date":r.get::<_,String>(2)?,"content":r.get::<_,String>(3)?}))).optional().map_err(error)?.unwrap_or(Value::Null)
        }
        Action::Todo {
            title: edited_title,
            body: edited_body,
            organization,
            id,
            day,
        } => {
            let (_, title, body, _) = notice(&tx, &organization, id)?;
            let title = edited_title.unwrap_or(title);
            let body = edited_body.unwrap_or(body);
            let existing: Option<i64> = tx
                .query_row("SELECT todo FROM notices WHERE id=?", [id], |r| r.get(0))
                .map_err(error)?;
            let task = if let Some(value) = existing {
                json!({"id":value})
            } else {
                journal::save(&tx,serde_json::from_value(json!({"kind":"todo","org":organization,"day":day,"tag":"inbox","title":title,"body":body,"id":null,"project":null,"source":null})).map_err(error)?)?
            };
            tx.execute(
                "UPDATE notices SET todo=?,unread=0,level=2,reacted=unixepoch() WHERE id=?",
                params![task["id"].as_i64(), id],
            )
            .map_err(error)?;
            task
        }
        Action::DraftReply {
            organization,
            id,
            text: body,
        } => {
            let body = text(&body, 14000)?;
            let (src, _, _, target) = notice(&tx, &organization, id)?;
            let config = source(&tx, &organization, &src)?;
            if config.reply_action.is_none() || target.is_empty() {
                return Err("This source does not support replies".into());
            }
            answered(&tx, id)?;
            let ticket = Uuid::new_v4().to_string();
            let stored = serde_json::to_string(&config).map_err(error)?;
            tx.execute(
                "INSERT OR IGNORE INTO inbox_replies VALUES(?,?,?,'draft',?,?)",
                params![ticket, id, body, stored, target],
            )
            .map_err(error)?;
            let (ticket, phase): (String, String) = tx
                .query_row(
                    "SELECT ticket,phase FROM inbox_replies WHERE notice=? AND body=?",
                    params![id, body],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .map_err(error)?;
            if phase != "draft" {
                return Err("This reply was already attempted. Check its delivery status.".into());
            }
            json!({"ticket":ticket,"source":config.name,"target":target,"body":body})
        }
        Action::CancelReply {
            organization,
            ticket,
        } => {
            tx.execute("DELETE FROM inbox_replies WHERE ticket=? AND phase='draft' AND notice IN (SELECT n.id FROM notices n JOIN inbox_sources s ON s.id=n.source WHERE s.org=?)",params![ticket,organization]).map_err(error)?;
            Value::Null
        }
        _ => return Err("Unknown notification command".into()),
    };
    tx.commit().map_err(error)?;
    Ok(result)
}
fn answered(db: &Connection, notice: i64) -> Result<()> {
    let phase: Option<String> = db
        .query_row(
            "SELECT phase FROM inbox_replies WHERE notice=? AND phase!='draft' ORDER BY phase='sent' DESC LIMIT 1",
            [notice],
            |r| r.get(0),
        )
        .optional()
        .map_err(error)?;
    match phase.as_deref() {
        None => Ok(()),
        Some("sent") => Err("A reply to this notification was already sent.".into()),
        Some(_) => Err("This reply was already attempted. Check its delivery status.".into()),
    }
}
pub fn submit_reply(
    db: &mut Connection,
    org: &str,
    ticket: &str,
    send: impl FnOnce(Value) -> Result<Value>,
) -> Result<()> {
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(error)?;
    let (id,body,saved,reviewed):(i64,String,String,String)=tx.query_row("SELECT notice,body,source_config,reviewed_target FROM inbox_replies WHERE ticket=? AND phase='draft'",[ticket],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?))).optional().map_err(error)?.ok_or("Reply was cancelled or already attempted")?;
    answered(&tx, id)?;
    let (sid, _, _, target) = notice(&tx, org, id)?;
    let src = source(&tx, org, &sid)?;
    if target != reviewed || serde_json::to_string(&src).map_err(error)? != saved {
        return Err("Source changed. Review the reply again".into());
    }
    let payload = normalize::reply(&src, &target, &body)?;
    let call = connector_call(
        org,
        &src,
        src.reply_action.as_deref().ok_or("No reply action")?,
        ticket,
        Some(payload),
    );
    tx.execute(
        "UPDATE inbox_replies SET phase='attempted' WHERE ticket=?",
        [ticket],
    )
    .map_err(error)?;
    tx.commit().map_err(error)?;
    let outcome = send(call).and_then(|response| {
        if response["ok"].as_bool() == Some(false)
            || response["object"] == "error"
            || response["err"].is_string()
        {
            Err("Service rejected the reply".into())
        } else {
            Ok(())
        }
    });
    let tx = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(error)?;
    let status = if outcome.is_ok() {
        "sent"
    } else {
        "unconfirmed"
    };
    tx.execute(
        "UPDATE inbox_replies SET phase=? WHERE ticket=?",
        params![status, ticket],
    )
    .map_err(error)?;
    if outcome.is_ok() {
        tx.execute(
            "UPDATE notices SET unread=0,level=2,reacted=unixepoch() WHERE id=?",
            [id],
        )
        .map_err(error)?;
    }
    tx.commit().map_err(error)?;
    outcome
}
