use crate::err;
type Result<T> = std::result::Result<T, String>;
use rusqlite::{params, Connection, OptionalExtension, Transaction, TransactionBehavior};
use serde_json::{json, Value};

fn score_candidate(successes: u64, samples: u64, total: u64) -> f64 {
    if samples == 0 {
        return f64::MAX;
    }
    successes.min(samples) as f64 / samples as f64
        + (2.0 * (total.max(samples) as f64).ln() / samples as f64).sqrt()
}

pub(crate) fn handle(
    db: &Connection,
    org: &str,
    space: &str,
    thread: &str,
    args: &Value,
) -> Result<Value> {
    let action = args["action"]
        .as_str()
        .ok_or("Choose an improvement action.")?;
    if ["org", "orgScope", "org_scope"]
        .iter()
        .any(|key| args.get(key).is_some_and(|v| v != org))
    {
        return Err("Use the current organization.".into());
    }
    if action == "rank" && args.get("candidates").is_some() {
        let mut candidates = args["candidates"]
            .as_array()
            .ok_or("Provide a list of candidates.")?
            .clone();
        for row in &candidates {
            if row["org_scope"] != org
                || !matches!(row["target"].as_str(), Some("skill" | "notice"))
            {
                return Err("Rank only skill or notice candidates from this organization.".into());
            }
        }
        rank_candidates(&mut candidates, |row| {
            Some((row["successes"].as_u64()?, row["samples"].as_u64()?))
        })?;
        return Ok(json!({"candidates":candidates}));
    }
    let behavior = if matches!(action, "observe" | "verify") {
        TransactionBehavior::Immediate
    } else {
        TransactionBehavior::Deferred
    };
    let tx = Transaction::new_unchecked(db, behavior).map_err(err)?;
    let scope = Scope {
        db: &tx,
        org,
        space,
    };
    let result = match action {
        "observe" => scope.observe(thread, args)?,
        "verify" => scope.verify(args)?,
        "proposals" | "rank" => json!({"proposals":scope.proposals(None,action=="rank")?}),
        _ => return Err("Unknown improvement action.".into()),
    };
    tx.commit().map_err(err)?;
    Ok(result)
}

pub(crate) fn observe_correction(
    db: &Connection,
    org: &str,
    space: &str,
    thread: &str,
    message: i64,
) -> Result<Option<i64>> {
    let scope = Scope { db, org, space };
    let result = scope.observe(thread, &json!({"messageId":message,"correction":true}))?;
    Ok(result["proposal"]["id"].as_i64())
}

#[derive(Clone, Copy, PartialEq)]
pub(crate) enum ProposalState {
    Proposed,
    Applied,
    Dismissed,
    RolledBack,
}

impl ProposalState {
    #[cfg(test)]
    const ALL: &'static [Self] = &[
        Self::Proposed,
        Self::Applied,
        Self::Dismissed,
        Self::RolledBack,
    ];
    fn as_str(&self) -> &'static str {
        match self {
            Self::Proposed => "proposed",
            Self::Applied => "applied",
            Self::Dismissed => "dismissed",
            Self::RolledBack => "rolled_back",
        }
    }
}

pub(crate) fn mark_applied(
    db: &Connection,
    org: &str,
    id: i64,
    runner: &str,
    skill: &str,
) -> Result<()> {
    let changed = db.execute(
        "UPDATE improvement_proposals SET org=CASE WHEN org='' THEN ?5 ELSE org END,
            state=?1,applied_at=?2,
            applied_seq=coalesce((SELECT max(m.id) FROM messages m JOIN threads t ON t.id=m.thread_id
                WHERE t.space_id=improvement_proposals.space_id),0),
            applied_runner=?3,applied_skill=?4
            WHERE (org=?5 OR (org='' AND ?5='personal' AND space_id='today')) AND id=?6 AND state=?7",
        params![ProposalState::Applied.as_str(), crate::clock::now(), runner, skill, org, id, ProposalState::Proposed.as_str()],
    ).map_err(err)?;
    if changed == 0 {
        return Err(crate::language::Language::for_database(db)
            .text(
                "Choose a pending improvement.",
                "대기 중인 개선 제안을 선택해 주세요.",
            )
            .into());
    }
    db.execute(
        "DELETE FROM improvement_verifications WHERE proposal_id=?",
        [id],
    )
    .map_err(err)?;
    Ok(())
}

pub(crate) fn list_for_org(
    db: &Connection,
    org: &str,
    hidden_orgs: &[String],
    hidden_bots: &[String],
) -> Result<Vec<Value>> {
    read_proposals(db, org, None, None, hidden_orgs, hidden_bots)
}

fn read_proposals(
    db: &Connection,
    org: &str,
    space: Option<&str>,
    id: Option<i64>,
    hidden_orgs: &[String],
    hidden_bots: &[String],
) -> Result<Vec<Value>> {
    let mut query = db.prepare(
            "SELECT p.id,p.target,p.patch,p.reason,
            v.metrics,
            (SELECT json_group_array(message_id ORDER BY message_id) FROM prompt_observations
             WHERE org=p.org AND space_id=p.space_id AND pattern=p.pattern),p.state,p.applied_runner,p.applied_skill,p.applied_at,p.org,p.space_id,s.name
            FROM improvement_proposals p JOIN spaces s ON s.id=p.space_id AND (s.org=p.org OR (s.id='today' AND s.kind='today' AND s.org=''))
            LEFT JOIN improvement_verifications v ON v.proposal_id=p.id
            WHERE p.org IS NOT NULL
              AND ((CASE WHEN p.org='' THEN 'personal' ELSE p.org END)=?1 OR (?1='all' AND ?2 IS NULL) OR (p.org=?1 AND ?2 IS NOT NULL))
              AND (?3 IS NULL OR p.id=?3)
              AND (p.space_id=?2 OR (?2 IS NULL AND s.connected=1 AND p.state='applied'
                   AND (CASE WHEN p.org='' THEN 'personal' ELSE p.org END) NOT IN (SELECT value FROM json_each(?4))
                   AND s.id NOT IN (SELECT value FROM json_each(?5))))
            ORDER BY CASE WHEN ?2 IS NULL THEN p.applied_at END DESC,p.id").map_err(err)?;
    let mut rows = query
        .query(params![
            org,
            space,
            id,
            json!(hidden_orgs).to_string(),
            json!(hidden_bots).to_string()
        ])
        .map_err(err)?;
    let mut proposals = Vec::new();

    while let Some(row) = rows.next().map_err(err)? {
        let metrics: Value = serde_json::from_str(
            row.get_ref(4)
                .map_err(err)?
                .as_str_or_null()
                .map_err(err)?
                .unwrap_or("null"),
        )
        .map_err(err)?;

        let ids: Vec<i64> =
            serde_json::from_str(&row.get::<_, String>(5).map_err(err)?).map_err(err)?;
        let state: String = row.get(6).map_err(err)?;
        let raw_org: String = row.get(10).map_err(err)?;
        let effective_org = if raw_org.is_empty() {
            "personal"
        } else {
            &raw_org
        };
        proposals.push(json!({
                "id":row.get::<_,i64>(0).map_err(err)?,
                "target":row.get::<_,String>(1).map_err(err)?,
                "patch":row.get::<_,String>(2).map_err(err)?,"reason":row.get::<_,String>(3).map_err(err)?,
                "org_scope":effective_org,
                "space":row.get::<_,String>(11).map_err(err)?,
                "space_name":row.get::<_,String>(12).map_err(err)?,
                "message_ids":ids,"verification":metrics,
                "state":if state=="proposed" && !metrics.is_null(){"verified"}else{&state},
                "applied_runner":row.get::<_,Option<String>>(7).map_err(err)?,
                "applied_skill":row.get::<_,Option<String>>(8).map_err(err)?,
                "applied_at":row.get::<_,Option<i64>>(9).map_err(err)?}));
    }
    Ok(proposals)
}

type Application = (String, Option<String>, Option<String>, String);
pub(crate) fn decide_state(
    db: &Connection,
    org: &str,
    id: i64,
    state: ProposalState,
) -> Result<Option<Application>> {
    let result = db
        .query_row(
            "UPDATE improvement_proposals SET state=?1
         WHERE org IS NOT NULL AND (?2='all' OR (CASE WHEN org='' THEN 'personal' ELSE org END)=?2) AND id=?3 AND state='applied'
         AND EXISTS(SELECT 1 FROM spaces s WHERE s.id=improvement_proposals.space_id
                    AND (s.org=improvement_proposals.org OR (s.id='today' AND s.kind='today' AND s.org='')) AND s.connected=1)
         RETURNING CASE WHEN org='' THEN 'personal' ELSE org END,applied_runner,applied_skill,space_id",
            params![state.as_str(), org, id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .optional()
        .map_err(err)?;
    if result.is_some() && state == ProposalState::RolledBack {
        db.execute(
            "DELETE FROM improvement_verifications WHERE proposal_id=?",
            [id],
        )
        .map_err(err)?;
    }
    Ok(result)
}

pub(crate) fn decided_proposal(
    db: &Connection,
    org: &str,
    space: &str,
    id: i64,
) -> Result<Option<Value>> {
    Ok(read_proposals(db, org, Some(space), Some(id), &[], &[])?.pop())
}

pub(crate) fn refresh_verifications(db: &Connection, org: &str, space: &str) -> Result<usize> {
    let mut q = db
        .prepare(
            "SELECT id,applied_seq FROM improvement_proposals
             WHERE org IS NOT NULL AND space_id=?2 AND (?1='' OR org=?1) AND state='applied' AND applied_seq IS NOT NULL",
        )
        .map_err(err)?;
    let pivots = q
        .query_map(params![org, space], |r| {
            Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?))
        })
        .map_err(err)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(err)?;
    let mut written = 0;
    for (id, pivot) in pivots {
        let counts = |after: bool| -> Result<(i64, i64)> {
            db.query_row(
                "SELECT count(*),coalesce(sum(f.correction),0) FROM inferred_feedback f JOIN messages m ON m.id=f.message_id
                 JOIN threads t ON t.id=m.thread_id WHERE t.space_id=?1 AND (CASE WHEN ?3 THEN f.message_id>?2 ELSE f.message_id<=?2 END)",
                params![space, pivot, after],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map_err(err)
        };
        let (before, before_corrections) = counts(false)?;
        let (after, after_corrections) = counts(true)?;
        if before == 0 || after < 5 {
            continue;
        }
        let metrics = verification(
            &json!({"beforeSamples":before,"beforeCorrections":before_corrections,
            "afterSamples":after,"afterCorrections":after_corrections}),
        )?;
        written += db.execute(
            "INSERT INTO improvement_verifications(proposal_id,metrics,created_at) VALUES(?,?,?)
             ON CONFLICT(proposal_id) DO UPDATE SET metrics=excluded.metrics,created_at=excluded.created_at
             WHERE improvement_verifications.metrics<>excluded.metrics",
            params![id, metrics.to_string(),crate::clock::now()],
        ).map_err(err)?;
    }
    Ok(written)
}

struct Scope<'a> {
    db: &'a Connection,
    org: &'a str,
    space: &'a str,
}

impl Scope<'_> {
    fn observe(&self, thread: &str, args: &Value) -> Result<Value> {
        let message = args["messageId"].as_i64().ok_or("Choose a user message.")?;
        let body:String=self.db.query_row("SELECT m.body FROM messages m JOIN threads t ON t.id=m.thread_id
            JOIN spaces s ON s.id=t.space_id WHERE m.id=? AND m.role='user' AND m.thread_id=? AND t.space_id=? AND s.org=? AND s.connected=1",
            params![message,thread,self.space,self.org],|r|r.get(0)).map_err(|_|"Choose a user message in this conversation.")?;
        let pattern = body
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
            .to_lowercase();
        if pattern.is_empty() || pattern.chars().count() > 8000 {
            return Err("Choose a nonempty prompt within 8000 characters.".into());
        }
        let target = match args.get("target").map(Value::as_str) {
            None | Some(Some("skill")) => "skill",
            Some(Some("soul")) => "soul",
            _ => return Err("Choose skill or soul.".into()),
        };
        let owner = if self.org.is_empty() && self.space == "today" {
            "personal"
        } else {
            self.org
        };
        let correction = args["correction"] == true;
        let inserted = self
            .db
            .execute(
                "INSERT INTO prompt_observations(message_id,org,space_id,pattern,correction)
            VALUES(?,?,?,?,?) ON CONFLICT(message_id) DO UPDATE SET correction=1
              WHERE excluded.correction=1 AND prompt_observations.correction=0
              AND prompt_observations.space_id=excluded.space_id AND prompt_observations.org=excluded.org
              AND prompt_observations.pattern=excluded.pattern",
                params![message, owner, self.space, pattern, correction],
            )
            .map_err(err)?;
        let samples: i64 = self
            .db
            .query_row(
                "SELECT count(*) FROM prompt_observations WHERE org=? AND space_id=? AND pattern=?",
                params![owner, self.space, pattern],
                |r| r.get(0),
            )
            .map_err(err)?;
        if inserted == 1 && (correction || samples >= 3) {
            let reason = if correction {
                "correction"
            } else {
                "repeated_prompt"
            };
            self.db.execute("INSERT INTO improvement_proposals(org,space_id,pattern,target,patch,reason) VALUES(?,?,?,?,?,?)
                ON CONFLICT(org,space_id,pattern,target) DO NOTHING",params![owner,self.space,pattern,target,format!("- {}",body.trim()),reason]).map_err(err)?;
        }
        let id=self.db.query_row("SELECT id FROM improvement_proposals WHERE org=? AND space_id=? AND pattern=? AND target=?",
            params![owner,self.space,pattern,target],|r|r.get::<_,i64>(0)).optional().map_err(err)?;
        let proposal = match id {
            Some(id) => Scope {
                db: self.db,
                org: owner,
                space: self.space,
            }
            .proposals(Some(id), false)?
            .pop(),
            None => None,
        };
        Ok(json!({"samples":samples,"proposal":proposal}))
    }

    fn verify(&self, args: &Value) -> Result<Value> {
        let id = args["id"].as_i64().ok_or("Choose a proposal.")?;
        let metrics = verification(args)?;
        let changed = self
            .db
            .execute(
                "INSERT INTO improvement_verifications(proposal_id,metrics,created_at)
            SELECT id,?,? FROM improvement_proposals WHERE id=? AND org=? AND space_id=? AND state IN ('proposed','applied')
            ON CONFLICT(proposal_id) DO UPDATE SET metrics=excluded.metrics,created_at=excluded.created_at",
                params![metrics.to_string(),crate::clock::now(), id, self.org, self.space],
            )
            .map_err(err)?;
        if changed != 1 {
            return Err("Choose a proposal in this workspace.".into());
        }
        Ok(metrics)
    }

    fn proposals(&self, id: Option<i64>, rank: bool) -> Result<Vec<Value>> {
        let mut proposals = read_proposals(self.db, self.org, Some(self.space), id, &[], &[])?;
        if rank {
            rank_candidates(&mut proposals, |row| {
                let metrics = &row["verification"];
                if metrics.is_null() {
                    Some((0, 0))
                } else {
                    Some((
                        metrics["after_successes"].as_u64()?,
                        metrics["after_samples"].as_u64()?,
                    ))
                }
            })?;
        }
        Ok(proposals)
    }
}

fn rank_candidates(
    rows: &mut [Value],
    counts: impl Fn(&Value) -> Option<(u64, u64)>,
) -> Result<()> {
    let mut total = 0u64;
    let mut stats = Vec::with_capacity(rows.len());
    for row in rows.iter() {
        let (successes, samples) = counts(row)
            .filter(|(s, n)| s <= n)
            .ok_or("Provide valid successes and samples.")?;
        stats.push((successes, samples));
        total = total.saturating_add(samples);
    }
    for (item, (successes, samples)) in rows.iter_mut().zip(stats) {
        item["score"] = json!(score_candidate(successes, samples, total));
    }
    rows.sort_by(|a, b| {
        b["score"]
            .as_f64()
            .unwrap_or_default()
            .total_cmp(&a["score"].as_f64().unwrap_or_default())
    });
    Ok(())
}

fn verification(args: &Value) -> Result<Value> {
    let counts = |prefix: &str| -> Result<(u64, u64, f64)> {
        let samples = args[format!("{prefix}Samples")]
            .as_u64()
            .filter(|n| *n > 0)
            .ok_or("Provide positive sample counts.")?;
        let successes = match (
            args.get(format!("{prefix}Successes")),
            args.get(format!("{prefix}Corrections")),
        ) {
            (Some(s), None) => s.as_u64().filter(|n| *n <= samples),
            (None, Some(c)) => c.as_u64().and_then(|n| samples.checked_sub(n)),
            _ => None,
        }
        .ok_or("Provide successes or corrections within the sample count.")?;
        Ok((samples, successes, successes as f64 / samples as f64))
    };
    let (before, passed, old) = counts("before")?;
    let (after, successes, new) = counts("after")?;
    Ok(
        json!({"before_samples":before,"after_samples":after,"before_successes":passed,"after_successes":successes,
        "before_rate":old,"after_rate":new,"before_correction_rate":(before-passed)as f64/before as f64,
        "after_correction_rate":(after-successes)as f64/after as f64,"rollback_recommended":new<old}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn application_records_the_message_boundary_and_skill() {
        let root = tempfile::tempdir().unwrap();
        let db = crate::workspace::model::database(root.path()).unwrap();
        db.execute_batch(
            "INSERT INTO spaces(id,kind,name,org) VALUES('s','project','Site','team');
        INSERT INTO threads(id,space_id,title) VALUES('t','s','Thread');
        INSERT INTO messages(thread_id,role,body) VALUES('t','user','fix');",
        )
        .unwrap();
        let message = db.last_insert_rowid();
        let id = observe_correction(&db, "team", "s", "t", message)
            .unwrap()
            .unwrap();
        db.execute(
            "INSERT INTO messages(thread_id,role,body) VALUES('t','assistant','done')",
            [],
        )
        .unwrap();
        let boundary = db.last_insert_rowid();
        mark_applied(&db, "team", id, "claude", "repeat-1").unwrap();
        let row = list_for_org(&db, "team", &[], &[]).unwrap().pop().unwrap();
        assert_eq!(row["state"], "applied");
        assert_eq!(row["applied_runner"], "claude");
        assert_eq!(row["applied_skill"], "repeat-1");
        assert!(row["applied_at"].is_i64());
        assert_eq!(
            db.query_row(
                "SELECT applied_seq FROM improvement_proposals WHERE org='team'",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            boundary
        );
        assert!(list_for_org(&db, "all", &["team".into()], &[])
            .unwrap()
            .is_empty());
        assert!(list_for_org(&db, "all", &[], &["s".into()])
            .unwrap()
            .is_empty());
    }

    #[test]
    fn lifecycle_matches_schema() {
        let schema = include_str!("../schema.sql")
            .split("CREATE TABLE \"improvement_proposals\"")
            .nth(1)
            .unwrap()
            .split(") STRICT")
            .next()
            .unwrap();
        let values = ProposalState::ALL
            .iter()
            .map(|s| format!("'{}'", s.as_str()))
            .collect::<Vec<_>>()
            .join(",");
        assert!(schema.contains(&format!("CHECK(state IN ({values}))")));
    }

    #[test]
    fn notice_and_skill_suggestions_rank_within_one_organization() {
        let db = rusqlite::Connection::open_in_memory().unwrap();
        let mut args = serde_json::json!({"action":"rank","candidates":[
            {"id":"a","org_scope":"team","target":"skill","samples":10,"successes":3},
            {"id":"b","org_scope":"team","target":"notice","samples":10,"successes":9}
        ]});
        let result = handle(&db, "team", "project", "thread", &args).unwrap();
        assert_eq!(result["candidates"][0]["id"], "b");
        args["candidates"][1]["org_scope"] = serde_json::json!("personal");
        assert!(handle(&db, "team", "project", "thread", &args).is_err());
    }
    #[test]
    fn confidence_bonus_explores_rare_suggestions_without_randomness() {
        assert!(score_candidate(8, 10, 100) > score_candidate(3, 10, 100));
        assert!(score_candidate(1, 2, 100) > score_candidate(10, 20, 100));
        assert!(score_candidate(0, 0, 0).is_finite());
        assert!(score_candidate(0, 0, 100) > score_candidate(1, 1, 100));
        assert_eq!(score_candidate(8, 10, 100), score_candidate(8, 10, 100));
    }

    #[test]
    fn higher_correction_rates_recommend_rollback_and_zero_samples_are_invalid() {
        let mut data = json!({"beforeSamples":10,"beforeCorrections":2,"afterSamples":20,"afterCorrections":5});
        let record = verification(&data).unwrap();
        assert_eq!(record["after_correction_rate"], 0.25);
        assert_eq!(record["rollback_recommended"], true);
        data["beforeSamples"] = json!(0);
        assert!(verification(&data).is_err());
    }
}
