use crate::err;
type Result<T> = std::result::Result<T, String>;
use rusqlite::{params, Connection, OptionalExtension, Transaction, TransactionBehavior};
use serde_json::{json, Value};

pub(crate) const SCHEMA:&str="CREATE TABLE IF NOT EXISTS prompt_observations(
    message INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,org TEXT NOT NULL,
    space TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,pattern TEXT NOT NULL,correction INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS repeated_prompts ON prompt_observations(org,space,pattern);
    CREATE TABLE IF NOT EXISTS improvement_proposals(
    id INTEGER PRIMARY KEY,org TEXT NOT NULL,space TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
    pattern TEXT NOT NULL,target TEXT NOT NULL,patch TEXT NOT NULL,reason TEXT NOT NULL,UNIQUE(org,space,pattern,target));
    CREATE TABLE IF NOT EXISTS improvement_verifications(
    id INTEGER PRIMARY KEY,proposal INTEGER NOT NULL REFERENCES improvement_proposals(id) ON DELETE CASCADE,
    metrics TEXT NOT NULL,created_at INTEGER NOT NULL DEFAULT(unixepoch()));
    CREATE INDEX IF NOT EXISTS proposal_metrics ON improvement_verifications(proposal,id)";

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

pub(crate) fn refresh_verifications(db: &Connection, org: &str, space: &str) -> Result<usize> {
    let mut q = db
        .prepare(
            "SELECT p.id,(SELECT max(o.message) FROM prompt_observations o WHERE o.org=p.org AND o.space=p.space AND o.pattern=p.pattern)
             FROM improvement_proposals p WHERE p.org=? AND p.space=?",
        )
        .map_err(err)?;
    let pivots = q
        .query_map(params![org, space], |r| {
            Ok((r.get::<_, i64>(0)?, r.get::<_, Option<i64>>(1)?))
        })
        .map_err(err)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(err)?;
    let mut written = 0;
    for (id, pivot) in pivots {
        let Some(pivot) = pivot else { continue };
        let counts = |after: bool| -> Result<(i64, i64)> {
            db.query_row(
                "SELECT count(*),coalesce(sum(f.correction),0) FROM message_feedback f JOIN messages m ON m.id=f.message
                 JOIN threads t ON t.id=m.thread WHERE t.space=?1 AND (CASE WHEN ?3 THEN f.message>?2 ELSE f.message<=?2 END)",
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
        let latest: Option<String> = db
            .query_row(
                "SELECT metrics FROM improvement_verifications WHERE proposal=? ORDER BY id DESC LIMIT 1",
                [id],
                |r| r.get(0),
            )
            .optional()
            .map_err(err)?;
        if latest.as_deref() == Some(metrics.to_string().as_str()) {
            continue;
        }
        db.execute(
            "INSERT INTO improvement_verifications(proposal,metrics) VALUES(?,?)",
            params![id, metrics.to_string()],
        )
        .map_err(err)?;
        written += 1;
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
        let body:String=self.db.query_row("SELECT m.body FROM messages m JOIN threads t ON t.id=m.thread
            JOIN spaces s ON s.id=t.space WHERE m.id=? AND m.role='user' AND m.thread=? AND t.space=? AND s.org=? AND s.connected=1",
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
        let correction = args["correction"] == true;
        let inserted = self
            .db
            .execute(
                "INSERT INTO prompt_observations(message,org,space,pattern,correction)
            VALUES(?,?,?,?,?) ON CONFLICT(message) DO UPDATE SET correction=1
              WHERE excluded.correction=1 AND prompt_observations.correction=0
              AND prompt_observations.space=excluded.space AND prompt_observations.org=excluded.org
              AND prompt_observations.pattern=excluded.pattern",
                params![message, self.org, self.space, pattern, correction],
            )
            .map_err(err)?;
        let samples: i64 = self
            .db
            .query_row(
                "SELECT count(*) FROM prompt_observations WHERE org=? AND space=? AND pattern=?",
                params![self.org, self.space, pattern],
                |r| r.get(0),
            )
            .map_err(err)?;
        if inserted == 1 && (correction || samples >= 3) {
            let reason = if correction {
                "correction"
            } else {
                "repeated_prompt"
            };
            self.db.execute("INSERT INTO improvement_proposals(org,space,pattern,target,patch,reason) VALUES(?,?,?,?,?,?)
                ON CONFLICT(org,space,pattern,target) DO NOTHING",params![self.org,self.space,pattern,target,format!("- {}",body.trim()),reason]).map_err(err)?;
        }
        let id=self.db.query_row("SELECT id FROM improvement_proposals WHERE org=? AND space=? AND pattern=? AND target=?",
            params![self.org,self.space,pattern,target],|r|r.get::<_,i64>(0)).optional().map_err(err)?;
        let proposal = match id {
            Some(id) => self.proposals(Some(id), false)?.pop(),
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
                "INSERT INTO improvement_verifications(proposal,metrics)
            SELECT id,? FROM improvement_proposals WHERE id=? AND org=? AND space=?",
                params![metrics.to_string(), id, self.org, self.space],
            )
            .map_err(err)?;
        if changed != 1 {
            return Err("Choose a proposal in this workspace.".into());
        }
        Ok(metrics)
    }

    fn proposals(&self, id: Option<i64>, rank: bool) -> Result<Vec<Value>> {
        let mut query=self.db.prepare("SELECT p.id,p.target,p.patch,p.reason,
            (SELECT metrics FROM improvement_verifications WHERE proposal=p.id ORDER BY id DESC LIMIT 1),
            (SELECT json_group_array(message ORDER BY message) FROM prompt_observations
             WHERE org=p.org AND space=p.space AND pattern=p.pattern)
            FROM improvement_proposals p WHERE org=?1 AND space=?2 AND (?3 IS NULL OR id=?3) ORDER BY id").map_err(err)?;
        let mut rows = query
            .query(params![self.org, self.space, id])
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
            proposals.push(json!({"id":row.get::<_,i64>(0).map_err(err)?,"target":row.get::<_,String>(1).map_err(err)?,
                "patch":row.get::<_,String>(2).map_err(err)?,"reason":row.get::<_,String>(3).map_err(err)?,
                "org_scope":self.org,"space":self.space,"message_ids":ids,"verification":metrics,
                "state":if metrics.is_null(){"proposed"}else{"verified"}}));
        }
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
