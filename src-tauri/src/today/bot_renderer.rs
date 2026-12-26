use super::*;

pub(super) fn settings(
    tx: &rusqlite::Transaction<'_>,
    org: &str,
    bot: &str,
    op: &str,
    expected: Option<i64>,
    patch: &Value,
) -> Result<Value> {
    let (_, mut memory) = basic(tx, org, bot)?;
    let (mut meta, mut paused) = tx
        .query_row(
            "SELECT meta,paused FROM bot_renderer_settings WHERE bot_id=?",
            [bot],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, bool>(1)?)),
        )
        .optional()
        .map_err(err)?
        .map(|(s, b)| serde_json::from_str(&s).map(|v: Value| (v, b)))
        .transpose()
        .map_err(err)?
        .unwrap_or((json!({}), false));
    let mut d = definition(tx, org, bot)?;
    let mut revision = version(tx, bot)?;
    if op != "get" {
        if expected != Some(revision) {
            return Err(crate::language::Language::for_database(tx)
                .text(
                    "The bot settings changed. Refresh to see them.",
                    "봇 설정이 변경됐어요. 새로고침해 주세요.",
                )
                .into());
        }
        match op {
            "pause" | "activate" => paused = op == "pause",
            "save" => {
                if patch.to_string().len() > 32_000 {
                    return Err("Bot settings are too large.".into());
                }
                if let Some(name) = patch["name"].as_str() {
                    d.name = name.into();
                }
                if let Some(duty) = patch["responsibility"].as_str() {
                    d.duty = duty.into();
                }
                if let Some(skills) = patch.get("skills") {
                    d.skills = serde_json::from_value(skills.clone()).map_err(err)?;
                }
                if let Some(runner) = patch.get("provider") {
                    d.runner = serde_json::from_value(runner.clone()).map_err(err)?;
                }
                if let Some(scope) = patch.get("scope") {
                    d.projects = match scope["kind"].as_str() {
                        Some("projects") => {
                            serde_json::from_value(scope["ids"].clone()).map_err(err)?
                        }
                        Some("orgs") if scope["orgs"] == json!([org]) => vec![],
                        _ => return Err(crate::language::Language::for_database(tx)
                            .text(
                                "Choose the bot's organization or projects in that organization.",
                                "봇이 속한 조직 또는 그 조직의 프로젝트를 선택해 주세요.",
                            )
                            .into()),
                    };
                }
                validate(tx, org, &d)?;
                if let Some(ask) = patch.get("ask") {
                    let kinds: Vec<String> = serde_json::from_value(ask.clone())
                        .map_err(|_| "Unknown approval category.")?;
                    if kinds.iter().any(|kind| {
                        !matches!(
                            kind.as_str(),
                            "publish" | "merge" | "send" | "delete-outside"
                        )
                    }) {
                        return Err("Unknown approval category.".into());
                    }
                    calls::allow(tx, org, bot, &kinds)?;
                }
                if let Some(sections) = patch.get("memorySections") {
                    let input = serde_json::from_value(sections.clone())
                        .map_err(|e| format!("Bot memory sections are invalid: {e}"))?;
                    memory = super::memory::save_sections(tx, org, bot, input)?;
                } else if let Some(text) = patch["memory"].as_str() {
                    memory = super::memory::save_text(tx, org, bot, text)?;
                }
                if let Some(report) = patch.get("dailyReport") {
                    crate::today::reports::set_report(
                        tx,
                        org,
                        bot,
                        report["time"].as_str().unwrap_or("18:00"),
                        report["enabled"]
                            .as_bool()
                            .ok_or("Invalid report setting")?,
                        "ko",
                        report["tz"].as_str(),
                    )?;
                }
                for key in ["avatar", "watch", "autonomy"] {
                    if let Some(v) = patch.get(key) {
                        meta[key] = v.clone();
                    }
                }
                tx.execute(
                    "UPDATE spaces SET name=?,memory=? WHERE id=?",
                    params![d.name.trim(), memory, bot],
                )
                .map_err(err)?;
            }
            _ => return Err("Unknown bot settings action.".into()),
        }
        revision += 1;
        tx.execute("INSERT INTO bot_renderer_settings(bot_id,meta,paused)VALUES(?,?,?) ON CONFLICT(bot_id) DO UPDATE SET meta=excluded.meta,paused=excluded.paused",params![bot,meta.to_string(),paused]).map_err(err)?;
        if let ("save", Some(watch)) = (op, patch.get("watch")) {
            crate::inbox::model::watches::sync(tx, org, bot, watch)?;
        }
        let automatic = !paused && meta["autonomy"] == "auto";
        tx.execute("INSERT INTO bot_config(bot_id,definition,revision,autonomous) VALUES(?,?,?,?) ON CONFLICT(bot_id) DO UPDATE SET definition=excluded.definition,revision=excluded.revision,autonomous=excluded.autonomous",params![bot,json!(d).to_string(),revision,automatic]).map_err(err)?;
    }
    Ok(
        json!({"id":bot,"name":d.name,"projectId":bot,"responsibility":d.duty,"skills":d.skills,"provider":d.runner,"memory":memory,"revision":revision,"status":if paused{"paused"}else{"active"},"reason":""}),
    )
}
