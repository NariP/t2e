use super::{error, number, page, validate_org, Context, Result, Scope};
use rusqlite::{params, Connection, OptionalExtension, Transaction, TransactionBehavior};
use serde::Deserialize;
use serde_json::{json, Value};

const MISSING: &str = "No such memory in this scope.";
const VISIBLE: &str = "
    coalesce(nullif(m.org,''),s.org) IN (SELECT value FROM json_each(?1))
    AND coalesce(nullif(m.org,''),s.org) NOT IN (SELECT value FROM json_each(?2))
    AND s.id NOT IN (SELECT value FROM json_each(?3))
    AND s.connected=1 AND (s.org=m.org OR s.id='today' OR (m.org='' AND m.scope_kind='project'))
    AND (m.scope_kind!='personal' OR m.org='personal')
    AND (m.scope_kind!='project' OR (s.kind='project' AND (?4 IS NULL OR m.space_id=?4)))
    AND NOT EXISTS (
        SELECT 1 FROM journal j WHERE m.source_ref LIKE 'journal:%'
        AND j.id=substr(m.source_ref,9) AND j.org!=coalesce(nullif(m.org,''),s.org)
    )
    AND NOT EXISTS (
        SELECT 1 FROM messages msg JOIN threads t ON t.id=msg.thread_id
        JOIN spaces owner ON owner.id=t.space_id
        WHERE msg.id=CASE
            WHEN m.source_ref LIKE 'msg:#%' THEN substr(m.source_ref,6)
            WHEN m.source_ref LIKE 'journal:%' THEN (SELECT source_message_id FROM journal WHERE id=substr(m.source_ref,9))
        END AND (msg.internal=1 OR owner.id IN (SELECT value FROM json_each(?3))
            OR owner.org IN (SELECT value FROM json_each(?2))
            OR (owner.id!='today' AND owner.org!=coalesce(nullif(m.org,''),s.org)))
    )";

const NOTICE_SCOPE: &str = "
    AND NOT EXISTS (
        SELECT 1 FROM notices n JOIN inbox_sources feed ON feed.id=n.inbox_source_id
        WHERE m.source_ref LIKE 'notice:%' AND n.id=substr(m.source_ref,8)
        AND feed.org!=coalesce(nullif(m.org,''),s.org)
    )";

struct Access<'a> {
    inbox: bool,
    selected_org: Option<String>,
    orgs: String,
    hidden: String,
    bots: String,
    space: Option<&'a str>,
}

impl<'a> Access<'a> {
    fn revision(&self, tx: &Transaction<'_>, id: i64, kind: Option<&str>) -> Result<i64> {
        let notice_scope = if self.inbox { NOTICE_SCOPE } else { "" };
        tx.query_row(
            &format!(
                "SELECT m.revision FROM memories m JOIN spaces s ON s.id=m.space_id
             WHERE {VISIBLE}{notice_scope} AND m.id=?5 AND (?6 IS NULL OR m.scope_kind=?6)"
            ),
            params![self.orgs, self.hidden, self.bots, self.space, id, kind],
            |r| r.get(0),
        )
        .optional()
        .map_err(error)?
        .ok_or_else(|| MISSING.to_owned())
    }

    fn new(ctx: &Context, scope: &'a Scope, args: &Value) -> Result<Self> {
        Self::for_scope(ctx.db, ctx.root, scope, args)
    }

    fn for_scope(
        db: &Connection,
        path: &std::path::Path,
        scope: &'a Scope,
        args: &Value,
    ) -> Result<Self> {
        let requested = args["org"]
            .as_str()
            .map(str::trim)
            .filter(|v| !v.is_empty());
        let today = scope.space == "today" && scope.org.is_empty();
        if !today && (scope.org.is_empty() || requested.is_some_and(|org| org != scope.org)) {
            return Err("This conversation is scoped to its own organization.".into());
        }
        let root = crate::profile::ProfileRoot(path.to_owned());
        let orgs = if !today {
            json!([scope.org])
        } else if let Some(org) = requested {
            validate_org(path, org)?;
            json!([org])
        } else {
            let doc = root
                .read("organizations")
                .map_err(error)?
                .unwrap_or_default();
            match doc["organizations"].as_array() {
                Some(rows) if !rows.is_empty() => json!(rows
                    .iter()
                    .filter_map(|o| o["id"].as_str())
                    .collect::<Vec<_>>()),
                _ => {
                    let mut stmt = db.prepare("SELECT 'personal' UNION SELECT org FROM spaces WHERE connected=1 AND org<>''").map_err(error)?;
                    let ids = stmt
                        .query_map([], |row| row.get::<_, String>(0))
                        .map_err(error)?
                        .collect::<rusqlite::Result<Vec<_>>>()
                        .map_err(error)?;
                    json!(ids)
                }
            }
        };
        let bots = crate::today::dialogue::privacy(path, &scope.org)?;
        if bots.contains(&scope.space) {
            return Err("Choose a visible workspace.".into());
        }
        let prefs = root.read("preferences").map_err(error)?.unwrap_or_default();
        let hidden = json!(crate::profile::hidden_ids(&prefs, "organizations")).to_string();
        let inbox: bool = db
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE name='notices' AND type='table')",
                [],
                |r| r.get(0),
            )
            .map_err(error)?;
        Ok(Self {
            inbox,
            selected_org: if today {
                requested.map(str::to_owned)
            } else {
                Some(scope.org.clone())
            },
            orgs: orgs.to_string(),
            hidden,
            bots: json!(bots).to_string(),
            space: (!today).then_some(&scope.space),
        })
    }
}

pub(crate) fn pinned_notes(db: &Connection, thread: &str) -> Result<Vec<(i64, String, String)>> {
    let scope = super::scope(db, thread)?;
    let path = db
        .path()
        .and_then(|file| std::path::Path::new(file).parent())
        .ok_or("Missing profile directory")?;
    let access = Access::for_scope(db, path, &scope, &Value::Null)?;
    let notice_scope = if access.inbox { NOTICE_SCOPE } else { "" };
    let mut stmt = db
        .prepare(&format!(
            "SELECT m.id,m.category,m.body FROM memories m JOIN spaces s ON s.id=m.space_id
         WHERE m.space_id=?4 AND m.category!='run' AND m.archived=0 AND m.namespace!='do_not'
         AND {VISIBLE}{notice_scope} ORDER BY m.category='decision' DESC,m.id DESC LIMIT 40"
        ))
        .map_err(error)?;
    let rows = stmt
        .query_map(
            params![access.orgs, access.hidden, access.bots, scope.space],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .map_err(error)?;
    rows.collect::<rusqlite::Result<Vec<_>>>().map_err(error)
}

pub(in crate::workspace) fn search_project(
    db: &Connection,
    thread: &str,
    term: &str,
) -> Result<Vec<String>> {
    let scope = super::scope(db, thread)?;
    let path = db
        .path()
        .and_then(|file| std::path::Path::new(file).parent())
        .ok_or("Missing profile directory")?;
    let access = Access::for_scope(db, path, &scope, &Value::Null)?;
    let notice_scope = if access.inbox { NOTICE_SCOPE } else { "" };
    let mut stmt = db
        .prepare(&format!(
            "SELECT m.category,substr(m.body,1,1000)
        FROM memories m JOIN spaces s ON s.id=m.space_id WHERE m.space_id=?4 AND {VISIBLE}{notice_scope}
        AND m.archived=0 AND m.namespace!='do_not' AND instr(lower(m.body),lower(?5))>0
        ORDER BY m.id DESC LIMIT 12"
        ))
        .map_err(error)?;
    let rows = stmt
        .query_map(
            params![access.orgs, access.hidden, access.bots, scope.space, term],
            |r| {
                Ok(format!(
                    "{} · {}",
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?
                ))
            },
        )
        .map_err(error)?;
    rows.collect::<rusqlite::Result<Vec<_>>>().map_err(error)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Filters {
    id: Option<i64>,
    scope_kind: Option<String>,
    namespace: Option<String>,
    include_archived: Option<bool>,
    query: Option<String>,
    #[serde(default)]
    queries: Vec<String>,
}

fn check(name: &str, value: Option<&str>, allowed: &[&str]) -> Result<()> {
    if value.is_some_and(|v| !allowed.contains(&v)) {
        return Err(format!("{name} must be one of {}.", allowed.join(", ")));
    }
    Ok(())
}

impl Filters {
    fn validate(&self) -> Result<()> {
        check(
            "scopeKind",
            self.scope_kind.as_deref(),
            &["personal", "org", "project", "person"],
        )?;
        check(
            "namespace",
            self.namespace.as_deref(),
            &["fact", "preference", "do_not"],
        )?;
        Ok(())
    }
}

#[derive(Default)]
pub(super) struct Search {
    pub(super) terms: Vec<String>,
    pub(super) patterns: Vec<Option<String>>,
}

impl Search {
    pub(super) fn parse(args: &Value) -> Result<Self> {
        let f = Filters::deserialize(args).map_err(error)?;
        let mut terms = Vec::new();
        for term in f.query.iter().chain(&f.queries) {
            let term = term.trim().to_lowercase();
            if !term.is_empty() && !terms.contains(&term) {
                terms.push(term);
            }
        }
        if terms.len() > 3 {
            return Err("Use up to three search phrases.".into());
        }
        let mut patterns = Vec::new();
        if terms.iter().any(|term| term.chars().count() < 3) {
            for term in &terms {
                patterns.push(Some(format!(
                    "%{}%",
                    term.replace('\\', "\\\\")
                        .replace('%', "\\%")
                        .replace('_', "\\_")
                )));
            }
            patterns.resize(3, None);
        } else if !terms.is_empty() {
            patterns.push(Some(
                terms
                    .iter()
                    .map(|s| format!("\"{}\"", s.replace('"', "\"\"")))
                    .collect::<Vec<_>>()
                    .join(" OR "),
            ));
        }
        Ok(Self { terms, patterns })
    }
    pub(super) fn short(&self) -> bool {
        self.patterns.len() == 3
    }
}

pub(super) fn memory_list(ctx: &Context, scope: &Scope, args: &Value) -> Result<Value> {
    let f = Filters::deserialize(args).map_err(error)?;
    f.validate()?;
    let access = Access::new(ctx, scope, args)?;
    let notice_scope = if access.inbox { NOTICE_SCOPE } else { "" };
    let query = if f.id.is_some() {
        Search::default()
    } else {
        Search::parse(args)?
    };
    let candidates = if f.id.is_some() {
        "m.id=?5 AND "
    } else if !query.terms.is_empty() {
        ""
    } else if access.space.is_some() && f.scope_kind.as_deref() == Some("project") {
        "m.space_id=?4 AND "
    } else {
        "m.org IN (SELECT value FROM json_each(?1) UNION ALL SELECT '') AND "
    };
    const FROM_MEMORIES: &str = "FROM memories m JOIN spaces s ON s.id=m.space_id";
    const SEARCH: &str = "JOIN memories_fts ON memories_fts.rowid=m.id AND memories_fts MATCH ?9";
    const SHORT: &str = r"JOIN memories_fts ON memories_fts.rowid=m.id AND (memories_fts.body LIKE ?9 ESCAPE '\' OR memories_fts.excerpt LIKE ?9 ESCAPE '\' OR memories_fts.body LIKE ?10 ESCAPE '\' OR memories_fts.excerpt LIKE ?10 ESCAPE '\' OR memories_fts.body LIKE ?11 ESCAPE '\' OR memories_fts.excerpt LIKE ?11 ESCAPE '\')";
    const FILTERS: &str = "AND (?6 IS NULL OR m.scope_kind=?6)
        AND (CASE WHEN ?7 IS NULL THEN (?5 IS NOT NULL OR m.namespace!='do_not') ELSE m.namespace=?7 END)
        AND (?8 OR m.archived=0)";
    const LIST_COLUMNS: &str = "m.id,m.scope_kind,m.namespace,m.certainty,m.category,m.source_ref,
        substr(coalesce(nullif(m.excerpt,''),m.body),1,120),m.archived,m.revision";
    let search_filter = format!("WHERE {VISIBLE}{notice_scope} {FILTERS}");
    let filter = format!("WHERE {candidates}{VISIBLE}{notice_scope} {FILTERS}");
    let archived = f.include_archived.unwrap_or(false);
    let mut bindings = params![
        access.orgs,
        access.hidden,
        access.bots,
        access.space,
        f.id,
        f.scope_kind,
        f.namespace,
        archived
    ]
    .to_vec();
    bindings.extend(query.patterns.iter().map(|p| p as &dyn rusqlite::ToSql));
    let offset = number(args, "offset", 0, i64::MAX);
    let limit = number(args, "limit", 12, 40).max(1);
    let tx = Transaction::new_unchecked(ctx.db, TransactionBehavior::Deferred).map_err(error)?;
    let total: i64 = if f.id.is_none() {
        let count = if query.short() {
            format!("SELECT count(*) {FROM_MEMORIES} {SHORT} {search_filter}")
        } else if query.terms.is_empty() {
            format!("SELECT count(*) {FROM_MEMORIES} {filter}")
        } else {
            format!("SELECT count(*) {FROM_MEMORIES} {SEARCH} {filter}")
        };
        tx.query_row(&count, bindings.as_slice(), |r| r.get(0))
            .map_err(error)?
    } else {
        1
    };
    let sql = if f.id.is_some() {
        format!("SELECT {LIST_COLUMNS},m.body {FROM_MEMORIES} {filter}")
    } else if query.short() {
        bindings.extend(params![limit, offset]);
        format!("SELECT {LIST_COLUMNS},NULL AS body {FROM_MEMORIES} {SHORT} {search_filter} ORDER BY m.id DESC LIMIT ?12 OFFSET ?13")
    } else if query.terms.is_empty() {
        bindings.extend(params![limit, offset]);
        format!(
            "SELECT {LIST_COLUMNS},NULL AS body {FROM_MEMORIES} {filter} ORDER BY m.id DESC LIMIT ?9 OFFSET ?10"
        )
    } else {
        bindings.extend(params![limit, offset]);
        format!("SELECT {LIST_COLUMNS},NULL AS body {FROM_MEMORIES} {SEARCH} {filter} ORDER BY memories_fts.rank,m.id DESC LIMIT ?10 OFFSET ?11")
    };
    let mut rows = tx.prepare(&sql).map_err(error)?
        .query_map(bindings.as_slice(), |r| {
            let category: String = r.get(4)?;
            let mut row = json!({
                "id":r.get::<_,i64>(0)?, "scopeKind":r.get::<_,String>(1)?,
                "namespace":r.get::<_,String>(2)?, "certainty":r.get::<_,String>(3)?,
                "category":category,"kind":category,"sourceRef":r.get::<_,String>(5)?,
                "excerpt":r.get::<_,String>(6)?, "archived":r.get::<_,bool>(7)?, "revision":r.get::<_,i64>(8)?
            });
            if f.id.is_some() {
                row["content"] = json!(r.get::<_,String>(9)?);
            }
            Ok(row)
        }).map_err(error)?.collect::<rusqlite::Result<Vec<_>>>().map_err(error)?;
    tx.commit().map_err(error)?;
    if f.id.is_some() {
        return rows.pop().ok_or_else(|| MISSING.into());
    }
    Ok(json!({"memories":rows,"nextOffset":page(offset,rows.len(),total),"total":total}))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Save {
    #[serde(flatten)]
    fields: Filters,
    #[serde(alias = "category")]
    kind: Option<String>,
    certainty: Option<String>,
    source_ref: Option<String>,
    title: Option<String>,
    content: Option<String>,
    excerpt: Option<String>,
    archived: Option<bool>,
    #[serde(alias = "revision")]
    expected_revision: Option<i64>,
}

impl Save {
    fn body(&self) -> Result<Option<String>> {
        if self.title.is_none() && self.content.is_none() {
            return Ok(None);
        }
        let body = [self.title.as_deref(), self.content.as_deref()]
            .into_iter()
            .flatten()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>()
            .join("\n");
        if body.is_empty() || body.chars().count() > 12000 {
            return Err("A memory accepts 1 to 12000 characters.".into());
        }
        Ok(Some(body))
    }
    fn update(
        &self,
        tx: &Transaction<'_>,
        access: &Access<'_>,
        id: i64,
        body: Option<&str>,
        excerpt: Option<&str>,
    ) -> Result<(i64, i64)> {
        let expected = self
            .expected_revision
            .ok_or("Supply expectedRevision or revision when editing a memory.")?;
        let current = access.revision(tx, id, self.fields.scope_kind.as_deref())?;
        let changed = tx
            .execute(
                "UPDATE memories SET category=coalesce(?1,category), body=coalesce(?2,body),
             namespace=coalesce(?3,namespace), certainty=coalesce(?4,certainty),
             source_ref=coalesce(?5,source_ref), excerpt=coalesce(?6,excerpt),
             archived=coalesce(?7,archived), revision=revision+1 WHERE id=?8 AND revision=?9",
                params![
                    self.kind,
                    body,
                    self.fields.namespace,
                    self.certainty,
                    self.source_ref,
                    excerpt,
                    self.archived,
                    id,
                    expected
                ],
            )
            .map_err(error)?;
        if changed == 0 {
            return Err(format!(
                "Memory revision conflict: current revision {current}. Reload before editing."
            ));
        }
        Ok((id, current + 1))
    }
    fn insert(
        &self,
        tx: &Transaction<'_>,
        access: &Access<'_>,
        scope: &Scope,
        body: Option<&str>,
        excerpt: Option<&str>,
    ) -> Result<(i64, i64)> {
        if self.expected_revision.is_some() {
            return Err("Specify the memory id to update.".into());
        }
        let body = body.ok_or("Provide a memory title or content.")?;
        let requested = access.selected_org.as_deref();
        let default_scope = if scope.project {
            "project"
        } else if scope.space == "today" && requested.is_none() {
            "personal"
        } else {
            "org"
        };
        let kind = self.fields.scope_kind.as_deref().unwrap_or(default_scope);
        if kind == "project" && !scope.project {
            return Err("Save project memory from its project conversation.".into());
        }
        let org = requested
            .or((kind == "personal").then_some("personal"))
            .ok_or("Choose an organization for this memory.")?;
        if kind == "personal" && org != "personal" {
            return Err("Personal memory requires the personal organization.".into());
        }
        let notice_scope = if access.inbox { NOTICE_SCOPE } else { "" };
        let namespace = self.fields.namespace.as_deref().unwrap_or("fact");
        let category = self.kind.as_deref().unwrap_or("note");
        let certainty = self.certainty.as_deref().unwrap_or("fact");
        let source = self.source_ref.as_deref().unwrap_or("");
        let archived = self.archived.unwrap_or(false);
        let existing = tx.query_row(&format!(
            "SELECT m.id,m.revision FROM memories m JOIN spaces s ON s.id=m.space_id
             WHERE {VISIBLE}{notice_scope} AND m.space_id=?5 AND coalesce(nullif(m.org,''),s.org)=?6 AND m.scope_kind=?7
             AND m.category=?8 AND m.body=?9 AND m.namespace=?10 AND m.certainty=?11
             AND m.source_ref=?12 AND m.archived=?13"),
            params![access.orgs,access.hidden,access.bots,access.space,scope.space,org,kind,category,body,namespace,certainty,source,archived],
            |r|Ok((r.get::<_,i64>(0)?,r.get::<_,i64>(1)?))).optional().map_err(error)?;
        if let Some(found) = existing {
            Ok(found)
        } else {
            tx.execute("INSERT INTO memories(space_id,org,scope_kind,category,body,namespace,certainty,source_ref,excerpt,archived)
                VALUES(?,?,?,?,?,?,?,?,?,?)",params![scope.space,org,kind,category,body,namespace,certainty,source,excerpt,archived]).map_err(error)?;
            Ok((tx.last_insert_rowid(), 1))
        }
    }
}

pub(super) fn memory_save(ctx: &Context, scope: &Scope, args: &Value) -> Result<Value> {
    if ctx.read_only {
        return Err("This conversation is read-only; it cannot save memory.".into());
    }
    let save = Save::deserialize(args).map_err(error)?;
    save.fields.validate()?;
    check(
        "kind",
        save.kind.as_deref(),
        &["note", "run", "decision", "observation"],
    )?;
    check(
        "certainty",
        save.certainty.as_deref(),
        &["fact", "inferred", "proposal"],
    )?;
    if let Some(reference) = &save.source_ref {
        crate::workspace::model::journal::parse_reference(reference)?;
    }
    let body = save.body()?;
    let excerpt = save
        .excerpt
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or(body.as_deref())
        .map(|s| s.chars().take(120).collect::<String>());
    let access = Access::new(ctx, scope, args)?;
    if save.fields.id.is_none() && access.selected_org.is_none() {
        crate::today::dialogue::privacy(ctx.root, "personal")?;
    }
    let tx = Transaction::new_unchecked(ctx.db, TransactionBehavior::Immediate).map_err(error)?;
    let (id, revision) = if let Some(id) = save.fields.id {
        save.update(&tx, &access, id, body.as_deref(), excerpt.as_deref())?
    } else {
        save.insert(&tx, &access, scope, body.as_deref(), excerpt.as_deref())?
    };
    if save.source_ref.is_some() || access.selected_org.is_none() {
        access.revision(&tx, id, save.fields.scope_kind.as_deref())?;
    }
    tx.commit().map_err(error)?;
    Ok(json!({"id":id,"revision":revision,"saved":true}))
}

pub(super) fn memory_delete(ctx: &Context, scope: &Scope, args: &Value) -> Result<Value> {
    if !scope.project || ctx.read_only {
        return Err("Deleting memory requires a writable project conversation.".into());
    }
    let id = args["id"]
        .as_i64()
        .ok_or("Specify the numeric memory id to delete.")?;
    let access = Access::new(ctx, scope, args)?;
    let notice_scope = if access.inbox { NOTICE_SCOPE } else { "" };
    let deleted = ctx
        .db
        .execute(
            &format!(
                "DELETE FROM memories WHERE id IN (
         SELECT m.id FROM memories m JOIN spaces s ON s.id=m.space_id
         WHERE {VISIBLE}{notice_scope} AND m.id=?5 AND m.scope_kind='project')"
            ),
            params![access.orgs, access.hidden, access.bots, access.space, id],
        )
        .map_err(error)?;
    if deleted == 0 {
        return Err(MISSING.into());
    }
    Ok(json!({"id":id,"deleted":true}))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::workspace::{model, tools};

    struct Workspace {
        db: Connection,
        root: tempfile::TempDir,
    }

    impl Workspace {
        fn new() -> Self {
            let root = tempfile::tempdir().unwrap();
            let db = model::database(root.path()).unwrap();
            db.execute_batch(
                "INSERT INTO spaces(id,kind,name,org) VALUES
                 ('alpha','project','Alpha','work'),('beta','project','Beta','work'),
                 ('other','project','Other','other'),('bot','bot','Bot','work');
                 INSERT INTO threads(id,space_id,title) SELECT id,id,name FROM spaces;
                 INSERT INTO messages(id,thread_id,role,body) VALUES
                 (11,'alpha','user','Request'),(12,'other','user','Unrelated'),(13,'bot','user','Private');",
            ).unwrap();
            Self { db, root }
        }

        fn call(&self, thread: &str, action: &str, args: Value) -> Value {
            tools::call(
                &Context {
                    db: &self.db,
                    root: self.root.path(),
                    thread,
                    options: &serde_json::from_value(
                        json!({"runner":"claude","model":"","effort":null}),
                    )
                    .unwrap(),
                    notify: &|_| {},
                    read_only: false,
                },
                action,
                &args,
            )
        }

        fn save(&self, thread: &str, args: Value) -> i64 {
            let result = self.call(thread, "memory_save", args);
            assert_eq!(result["saved"], true, "{result}");
            result["id"].as_i64().unwrap()
        }

        fn list(&self, thread: &str, args: Value) -> Value {
            self.call(thread, "memory_list", args)
        }
    }

    #[test]
    fn a_broken_entry_in_the_hidden_lists_does_not_hide_every_memory() {
        let w = Workspace::new();
        w.save("alpha", json!({"content":"visible note"}));
        for lists in [
            json!({"enabled":true,"organizations":["other",null,7],"bots":["bot"]}),
            json!({"enabled":true,"organizations":["other"],"bots":["bot",null,7]}),
        ] {
            crate::profile::ProfileRoot(w.root.path().to_owned())
                .write("preferences", &json!({ "privacy": lists }))
                .unwrap();
            let found = w.list("alpha", json!({}));
            assert_eq!(
                found["memories"].as_array().map(Vec::len),
                Some(1),
                "{lists}: {found}"
            );
        }
    }

    #[test]
    fn parity_memory_accepts_twelve_thousand_unicode_characters() {
        let w = Workspace::new();
        let text = "한".repeat(12000);
        let id = w.save("alpha", json!({"content":text}));
        assert_eq!(w.list("alpha", json!({"id":id}))["content"], text);
        assert_ne!(
            w.call(
                "alpha",
                "memory_save",
                json!({"content":format!("{text}x")})
            )["saved"],
            true
        );
    }

    #[test]
    fn short_search_before_inbox_setup() {
        let w = Workspace::new();
        w.db.execute_batch("DROP TABLE IF EXISTS notices").unwrap();
        w.save("alpha", json!({"content":"short"}));
        assert_eq!(w.list("alpha", json!({"query":"sh"}))["total"], 1);
    }

    #[test]
    fn substring_memory() {
        let w = Workspace::new();
        for body in [
            "환불을 요청함",
            "환불했어요",
            "부분환불 처리",
            "myhobby refunds %_",
        ] {
            w.save("alpha", json!({"content":body}));
        }
        let unrelated = w.save("alpha", json!({"content":"전혀 다른 메모"}));
        w.db.execute("UPDATE memories SET excerpt='' WHERE id=?", [unrelated])
            .unwrap();
        for (q, n) in [
            ("환불", 3),
            ("환불을", 1),
            ("부분환불", 1),
            ("hobby", 1),
            ("refund", 1),
            ("%", 1),
            ("_", 1),
        ] {
            assert_eq!(w.list("alpha", json!({"query":q}))["total"], n, "{q}");
        }
    }
    #[test]
    fn mixed_search_merges_phrases_and_only_loads_content_by_id() {
        let w = Workspace::new();
        let id = w.save("alpha", json!({"kind":"decision","content":"결제 취소 refund","sourceRef":"msg:#11","excerpt":"환불","certainty":"inferred"}));
        w.save("alpha", json!({"content":"refund only"}));
        w.save("alpha", json!({"content":"unrelated"}));
        let first = w.list(
            "alpha",
            json!({"queries":["결제 취소","refund","환불"],"limit":1}),
        );
        assert_eq!(first["total"], 2, "{first}");
        assert_eq!(first["nextOffset"], 1);
        let row = &first["memories"][0];
        assert_eq!(row["id"], id + 1);
        let second = w.list(
            "alpha",
            json!({"queries":["결제 취소","refund","환불"],"offset":1}),
        );
        let row = &second["memories"][0];
        assert_eq!(row["id"], id);
        assert_eq!(row["scopeKind"], "project");
        assert_eq!(row["category"], "decision");
        assert_eq!(row["kind"], "decision");
        assert_eq!(row["namespace"], "fact");
        assert_eq!(row["certainty"], "inferred");
        assert_eq!(row["sourceRef"], "msg:#11");
        assert_eq!(row["excerpt"], "환불");
        assert_eq!(row["archived"], false);
        assert_eq!(row["revision"], 1);
        assert!(row.get("content").is_none() && row.get("body").is_none());
        assert_eq!(
            w.list("alpha", json!({"id":id}))["content"],
            "결제 취소 refund"
        );
        assert_eq!(w.list("alpha", json!({"query":"환불"}))["total"], 1);
        assert_eq!(
            w.list("alpha", json!({"query":"REFUND","offset":2}))["total"],
            2
        );
        assert_eq!(
            w.list("alpha", json!({"query":"refund \" OR unrelated"}))["total"],
            0
        );
    }

    #[test]
    fn org_and_person_are_shared_only_inside_the_org_and_projects_stay_local() {
        let w = Workspace::new();
        let personal = w.save(
            "today",
            json!({"scopeKind":"personal","content":"shared personal"}),
        );
        let org = w.save(
            "today",
            json!({"org":"work","scopeKind":"org","content":"shared org"}),
        );
        let person = w.save(
            "alpha",
            json!({"scopeKind":"person","content":"shared person"}),
        );
        let project = w.save("alpha", json!({"content":"shared project"}));
        let other = w.save("other", json!({"scopeKind":"org","content":"shared other"}));
        assert_eq!(
            w.list("today", json!({"scopeKind":"personal"}))["memories"][0]["id"],
            personal
        );
        assert_eq!(
            w.list("alpha", json!({"queries":["shared","personal"]}))["total"],
            3
        );
        assert_eq!(
            w.list("beta", json!({"scopeKind":"org"}))["memories"][0]["id"],
            org
        );
        assert_eq!(
            w.list("beta", json!({"scopeKind":"person"}))["memories"][0]["id"],
            person
        );
        assert_eq!(w.list("alpha", json!({"scopeKind":"personal"}))["total"], 0);
        assert!(w.list("beta", json!({"id":project}))["error"].is_string());
        assert!(w.list("alpha", json!({"org":"other"}))["error"].is_string());
        for id in [personal, other] {
            assert!(w.list("alpha", json!({"id":id,"includeArchived":true}))["error"].is_string());
            let rejected = w.call(
                "alpha",
                "memory_save",
                json!({"id":id,"revision":1,"content":"override"}),
            );
            assert!(rejected["error"].is_string());
            assert!(!rejected.to_string().contains("revision"));
        }
        assert!(w.call(
            "alpha",
            "memory_save",
            json!({"scopeKind":"personal","content":"private"})
        )["error"]
            .is_string());
    }

    #[test]
    fn privacy_excludes_hidden_org_bot_and_message_sources_even_on_direct_lookup() {
        let w = Workspace::new();
        let bot = w.save("bot", json!({"scopeKind":"org","content":"shared bot"}));
        let other = w.save(
            "other",
            json!({"scopeKind":"person","content":"shared other"}),
        );
        let linked = w.save(
            "alpha",
            json!({"content":"shared link","sourceRef":"msg:#13"}),
        );
        w.save("alpha", json!({"content":"shared visible"}));
        assert_eq!(w.list("alpha", json!({}))["total"], 3);
        crate::profile::ProfileRoot(w.root.path().to_path_buf())
            .write(
                "preferences",
                &json!({"privacy":{"enabled":true,"organizations":["other"],"bots":["bot"]}}),
            )
            .unwrap();
        assert_eq!(w.list("today", json!({"query":"shared"}))["total"], 1);
        assert_eq!(w.list("today", json!({"query":"sh"}))["total"], 1);
        assert_eq!(w.list("alpha", json!({}))["total"], 1);
        for id in [bot, other, linked] {
            assert!(w.list("today", json!({"id":id}))["error"].is_string());
            assert!(w.call(
                "alpha",
                "memory_save",
                json!({"id":id,"revision":1,"archived":true})
            )["error"]
                .is_string());
        }
        assert!(w.call("alpha", "memory_delete", json!({"id":linked}))["error"].is_string());
        assert!(w.call("other", "memory_save", json!({"content":"hidden"}))["error"].is_string());
    }

    #[test]
    fn archive_and_edits_require_the_latest_revision_and_preserve_provenance() {
        let w = Workspace::new();
        let input = json!({"content":"old","sourceRef":"journal:9","certainty":"proposal","namespace":"preference"});
        let id = w.save("alpha", input.clone());
        assert_eq!(w.save("alpha", input), id);
        let changed = w.call(
            "alpha",
            "memory_save",
            json!({"id":id,"expectedRevision":1,"content":"new"}),
        );
        assert_eq!(changed["revision"], 2, "{changed}");
        assert_eq!(w.list("alpha", json!({"query":"old"}))["total"], 0);
        assert_eq!(w.list("alpha", json!({"query":"ne"}))["total"], 1);
        let stale = w.call(
            "alpha",
            "memory_save",
            json!({"id":id,"revision":1,"content":"stale"}),
        );
        assert!(
            stale["error"].as_str().unwrap().contains("revision 2"),
            "{stale}"
        );
        assert!(
            w.call("alpha", "memory_save", json!({"id":id,"content":"stale"}))["error"].is_string()
        );
        let archived = w.call(
            "alpha",
            "memory_save",
            json!({"id":id,"revision":2,"archived":true}),
        );
        assert_eq!(w.list("alpha", json!({"query":"ne"}))["total"], 0);
        assert_eq!(archived["revision"], 3);
        assert_eq!(w.list("alpha", json!({}))["total"], 0);
        assert!(w.list("alpha", json!({"id":id}))["error"].is_string());
        let row = w.list("alpha", json!({"id":id,"includeArchived":true}));
        assert_eq!(row["sourceRef"], "journal:9");
        assert_eq!(row["certainty"], "proposal");
        assert_eq!(row["namespace"], "preference");
        assert_eq!(row["content"], "new");
        assert_eq!(row["excerpt"], "new");
        assert_eq!(row["archived"], true);
        assert_eq!(
            w.list("alpha", json!({"query":"new","includeArchived":true}))["total"],
            1
        );
    }

    #[test]
    fn do_not_is_opt_in_and_excerpts_are_bounded_by_characters() {
        let w = Workspace::new();
        let body = "한".repeat(130);
        let visible = w.save("alpha", json!({"content":body,"kind":"run"}));
        let hidden = w.save("alpha",json!({"content":body,"kind":"run","namespace":"do_not","excerpt":"글".repeat(125),"sourceRef":"notice:5"}));
        assert_ne!(visible, hidden);
        let list = w.list("alpha", json!({"includeArchived":true}));
        assert_eq!(list["total"], 1);
        assert_eq!(list["memories"][0]["excerpt"], "한".repeat(120));
        let rules = w.list("alpha", json!({"namespace":"do_not"}));
        assert_eq!(rules["memories"][0]["excerpt"], "글".repeat(120));
        assert_eq!(rules["memories"][0]["sourceRef"], "notice:5");
        assert_eq!(w.list("alpha", json!({"id":hidden}))["content"], body);
        for key in [
            "scopeKind",
            "namespace",
            "certainty",
            "sourceRef",
            "archived",
            "id",
        ] {
            let invalid = w.call(
                "alpha",
                "memory_save",
                json!({"content":"bad",(key):"invalid"}),
            );
            assert!(invalid["error"].is_string(), "{key}: {invalid}");
        }
    }

    #[test]
    fn journal_message_link_survives_edits_and_is_visible_to_both_readers() {
        let w = Workspace::new();
        let saved = w.call(
            "alpha",
            "journal_save",
            json!({"kind":"memo","date":"2026-03-01","title":"Entry","sourceRef":"msg:#11"}),
        );
        let id = saved["id"].as_i64().unwrap();
        assert_eq!(saved["sourceRef"], "msg:#11");
        assert_eq!(
            w.call("alpha", "journal_save", json!({"id":id,"title":"Edited"}))["saved"],
            true
        );
        let records = w.call("alpha", "journal_list", json!({}));
        assert_eq!(records["records"][0]["sourceRef"], "msg:#11");
        let entries = model::journal::list(
            &w.db,
            serde_json::from_value(
                json!({"org":"work","tag":"","start":"2026-03-01","end":"2026-03-01"}),
            )
            .unwrap(),
        )
        .unwrap();
        assert_eq!(entries[0]["source"], 11);
        assert_eq!(entries[0]["sourceRef"], "msg:#11");
        assert_eq!(entries[0]["sourceThread"], "alpha");
        let invalid = w.call(
            "alpha",
            "journal_save",
            json!({"kind":"memo","date":"2026-03-01","title":"Wrong","sourceRef":"msg:#12"}),
        );
        assert!(invalid["error"].is_string());
        assert_eq!(
            w.call("alpha", "journal_list", json!({}))["records"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
    }

    #[test]
    fn invalid_sources_cannot_move_a_visible_memory_behind_a_privacy_filter() {
        let w = Workspace::new();
        let id = w.save("alpha", json!({"content":"keep"}));
        let foreign = w.call(
            "other",
            "journal_save",
            json!({"kind":"memo","date":"2026-03-01","title":"Elsewhere"}),
        );
        let foreign_id = foreign["id"].as_i64().unwrap();
        crate::profile::ProfileRoot(w.root.path().to_path_buf())
            .write(
                "preferences",
                &json!({"privacy":{"enabled":true,"organizations":["other"],"bots":["bot"]}}),
            )
            .unwrap();
        for reference in [
            format!("journal:{foreign_id}"),
            "msg:#12".to_owned(),
            "msg:#13".to_owned(),
        ] {
            let write = w.call(
                "alpha",
                "memory_save",
                json!({"id":id,"revision":1,"sourceRef":reference}),
            );
            assert!(write["error"].is_string(), "{write}");
            assert!(w.call(
                "alpha",
                "memory_save",
                json!({"content":"invalid","sourceRef":reference})
            )["error"]
                .is_string());
        }
        assert_eq!(w.list("alpha", json!({"id":id}))["revision"], 1);
    }

    #[test]
    fn today_respects_the_configured_org_list_and_project_legacy_rows_are_searchable() {
        let w = Workspace::new();
        w.db.execute(
            "INSERT INTO memories(space_id,category,body) VALUES('alpha','run','legacy record')",
            [],
        )
        .unwrap();
        w.save("other", json!({"content":"legacy elsewhere"}));
        crate::profile::ProfileRoot(w.root.path().to_path_buf())
            .write(
                "organizations",
                &json!({"organizations":[{"id":"work"},{"id":"personal"}]}),
            )
            .unwrap();
        assert_eq!(w.list("today", json!({"query":"legacy"}))["total"], 1);
        assert_eq!(
            w.list("alpha", json!({"query":"legacy"}))["memories"][0]["excerpt"],
            "legacy record"
        );
        assert_eq!(w.list("beta", json!({"query":"legacy"}))["total"], 0);
        assert!(w.list("today", json!({"org":"other"}))["error"].is_string());
        let project = w.save(
            "alpha",
            json!({"title":"Release","content":"Thursdays","kind":"decision"}),
        );
        assert_eq!(
            w.list("alpha", json!({"id":project}))["content"],
            "Release\nThursdays"
        );
        assert_eq!(
            w.call("alpha", "memory_delete", json!({"id":project}))["deleted"],
            true
        );
        assert_eq!(w.list("alpha", json!({"query":"Thursdays"}))["total"], 0);
    }

    #[test]
    fn notice_links_follow_the_source_organization() {
        let w = Workspace::new();
        crate::inbox::model::setup(&w.db).unwrap();
        w.db.execute_batch(
            "INSERT INTO inbox_sources(id,org,name,config) VALUES('feed','work','Feed','{}');
             INSERT INTO notices(id,inbox_source_id,external,sender,title,body,place,reply_target,attention,important)
             VALUES(5,'feed','event','','','','','',0,0);"
        ).unwrap();
        let id = w.save(
            "alpha",
            json!({"sourceRef":"notice:5","content":"notice link"}),
        );
        assert_eq!(w.list("alpha", json!({"id":id}))["sourceRef"], "notice:5");
        assert!(w.call(
            "other",
            "memory_save",
            json!({"sourceRef":"notice:5","content":"wrong"})
        )["error"]
            .is_string());
        assert_eq!(w.list("alpha", json!({"query":"no"}))["total"], 1);
        w.db.execute("UPDATE inbox_sources SET org='other' WHERE id='feed'", [])
            .unwrap();
        assert_eq!(w.list("alpha", json!({"query":"notice"}))["total"], 0);
        assert!(w.list("alpha", json!({"id":id}))["error"].is_string());
    }

    #[test]
    fn journal_model_accepts_message_pointers_and_clears_deleted_sources() {
        let w = Workspace::new();
        let entry = json!({"kind":"memo","day":"2026-03-01","org":"work","project":"alpha",
            "title":"Record","body":"Details","tag":"","sourceRef":"msg:#11"});
        let result = model::journal::save(&w.db, serde_json::from_value(entry).unwrap()).unwrap();
        assert_eq!(result["sourceRef"], "msg:#11");
        let records = w.call("alpha", "journal_list", json!({}));
        assert_eq!(records["records"][0]["sourceRef"], "msg:#11");
        w.db.execute("DELETE FROM messages WHERE id=11", [])
            .unwrap();
        let records = w.call("alpha", "journal_list", json!({}));
        assert!(records["records"][0]["sourceRef"].is_null());
    }
}
