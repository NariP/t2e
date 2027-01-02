use super::*;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Patch {
    name: Option<String>,
    responsibility: Option<String>,
}

pub(super) fn handle(
    db: &Connection,
    org: &str,
    operation: &str,
    id: Option<i64>,
    patch: Option<Patch>,
    hidden: &[String],
) -> Result<Value> {
    let list = operation == "list";
    if !list && id.is_none() {
        return Err("Choose a suggestion.".into());
    }
    let mut stmt=db.prepare("SELECT id,bot_id AS bot,definition FROM bot_proposals WHERE org=?1 AND state='pending' AND (?2 IS NULL OR id=?2) ORDER BY id").map_err(err)?;
    let mut rows = stmt.query(params![org, id]).map_err(err)?;
    let mut cards = vec![];
    while let Some(row) = rows.next().map_err(err)? {
        let proposal: i64 = row.get(0).map_err(err)?;
        let bot: Option<String> = row.get(1).map_err(err)?;
        if bot.as_ref().is_some_and(|id| hidden.contains(id)) {
            continue;
        }
        let mut d: Definition =
            serde_json::from_str(&row.get::<_, String>(2).map_err(err)?).map_err(err)?;
        if list {
            let mut card = json!({"id":format!("proposal-{proposal}"),"org":org,"kind":"bot","title":d.name,"summary":d.duty,"projectIds":d.projects,"status":"new","evidence":[]});
            if let Some(bot) = bot {
                let current = json!(definition(db, org, &bot)?);
                let proposed = json!(d);
                card["botId"] = json!(bot);
                card["kind"] = json!("bot-change");
                let reason = calls::reason(db, proposal)?;
                if !reason.is_empty() {
                    card["summary"] = json!(reason);
                }
                for (field, key) in [
                    ("responsibility", "duty"),
                    ("skills", "skills"),
                    ("scope", "projects"),
                    ("provider", "runner"),
                ] {
                    if current[key] != proposed[key] {
                        card["field"] = json!(field);
                        card["value"] = proposed[key].clone();
                        break;
                    }
                }
            }
            cards.push(card);
            continue;
        }
        let approve = match operation {
            "draft" => return Ok(json!({"kind":"bot","name":d.name,"responsibility":d.duty})),
            "accept" => true,
            "dismiss" => false,
            _ => return Err("Unsupported suggestion action".into()),
        };
        if let Some(patch) = patch.filter(|_| approve) {
            if let Some(name) = patch.name {
                d.name = name;
            }
            if let Some(duty) = patch.responsibility {
                d.duty = duty;
            }
            validate(db, org, &d)?;
            db.execute(
                "UPDATE bot_proposals SET definition=? WHERE id=? AND org=? AND state='pending'",
                params![json!(d).to_string(), proposal, org],
            )
            .map_err(err)?;
        }
        let result = decide(db, org, proposal, approve, hidden)?;
        return Ok(match result["bot"].as_str() {
            Some(bot) => json!({"result":{"bot":{"id":bot}}}),
            None => json!({"result":{}}),
        });
    }
    if !list {
        return Err(crate::language::Language::for_database(db)
            .text(
                "No bot suggestion that can be handled was found.",
                "처리 가능한 봇 제안을 찾지 못했어요.",
            )
            .into());
    }
    Ok(json!(cards))
}
