use super::{field, model, parse, Result, Rpc};
use crate::{renderer, routines, workspace};
use serde_json::{json, Value};
use tauri::Manager;

fn optional(value: &Value) -> Option<&Value> {
    (!value.is_null()).then_some(value)
}
impl Rpc<'_> {
    pub(super) fn transcript(&self, cmd: &str, args: &Value) -> Result<Value> {
        let id = field(args, "sessionId")?;
        self.session(id)?;
        match cmd {
            "session_servers" => {
                let action = field(args, "action")?;
                if action != "list" {
                    self.write()?;
                }
                let Some(app) = &self.host.app else {
                    return if action == "list" {
                        Ok(json!([]))
                    } else {
                        Err("Desktop unavailable".into())
                    };
                };
                workspace::dev_servers::dev_servers(
                    app.clone(),
                    app.state(),
                    id.into(),
                    action.into(),
                    args["id"].as_str().map(str::to_owned),
                )
            }
            "inquiry_progress" => {
                let receipts = model::relay::receipts(self.db, id)?;
                let mut result = Vec::new();
                for row in receipts.as_array().into_iter().flatten() {
                    let state = field(row, "state")?;
                    if row["action"] != "ask"
                        || matches!(state, "done" | "failed")
                        || row["expired"] == true
                        || self.session(field(row, "target")?).is_err()
                    {
                        continue;
                    }
                    let status = match state {
                        "running" => "answering",
                        "cancelled" => "cancelled",
                        _ => "pending",
                    };
                    result.push(json!({"id":row["request"],"targetTitle":row["title"],"question":row["instruction"],"status":status,"targetBusy":state=="running"}));
                }
                Ok(Value::Array(result))
            }
            "message_feedback" => {
                let value = optional(&args["value"]);
                if value.is_some() {
                    self.write()?;
                }
                renderer::feedback::update(
                    &mut model::database(&self.root.0)?,
                    id,
                    args["messageId"].as_str(),
                    value,
                    optional(&args["expected"]),
                )
            }
            _ => Err("Unsupported command".into()),
        }
    }
    pub(super) fn today_drawer(&self) -> Result<Value> {
        self.space("today")?;
        let ids = |rows: Value| {
            rows.as_array()
                .into_iter()
                .flatten()
                .filter_map(|row| row["id"].as_str().map(str::to_owned))
                .collect::<std::collections::HashSet<_>>()
        };
        let journal = ids(self.journal()?);
        let routines = ids(self.routines()?);
        let now = crate::clock::now();
        let mut items = Vec::new();
        let mut suggestions = Vec::new();
        for org in &self.device.orgs {
            let hidden = crate::today::dialogue::privacy(&self.root.0, org)?;
            let threads = crate::today::open_threads::scoped(self.db, org, &hidden, now)?;
            items.extend(threads.into_iter().filter(|item| {
                match item.source_kind.as_str() {
                    "journal" => journal.contains(&item.source_id),
                    "routine" => routines.contains(&item.source_id),
                    "notice" => true,
                    "job" => item
                        .project_id
                        .as_deref()
                        .is_some_and(|id| self.space(id).is_ok()),
                    _ => false,
                }
            }));
            suggestions.extend(crate::today::proposals::brief_items(
                self.db,
                Some(org),
                &[],
                &hidden,
                true,
            )?);
        }
        Ok(json!({"openThreads":items,"suggestions":suggestions}))
    }
    pub(super) fn journal(&self) -> Result<Value> {
        let mut entries = renderer::journal_entries(&self.root)?;
        entries
            .as_array_mut()
            .ok_or("Invalid journal")?
            .retain(|item| {
                item["org"].as_str().is_some_and(|id| self.org(id).is_ok())
                    && item["projectId"]
                        .as_str()
                        .filter(|id| !id.is_empty())
                        .is_none_or(|id| self.space(id).is_ok())
                    && item["source"]["sessionId"]
                        .as_str()
                        .is_none_or(|id| self.session(id).is_ok())
            });
        Ok(entries)
    }
    pub(super) fn routines(&self) -> Result<Value> {
        let mut results = Vec::new();
        for org in &self.device.orgs {
            let rows = routines::control(&self.root.0, org, routines::Action::List)?;
            for r in rows.as_array().into_iter().flatten() {
                let s = &r["spec"];
                if self.space(field(s, "spaceId")?).is_err()
                    || s["sessionId"]
                        .as_str()
                        .is_some_and(|id| self.session(id).is_err())
                {
                    continue;
                }
                let trigger = &s["trigger"];
                let schedule = trigger["kind"]
                    .as_str()
                    .filter(|kind| ["interval", "cron"].contains(kind))
                    .unwrap_or("clock");
                let next = r["nextAt"]
                    .as_i64()
                    .or_else(|| trigger["at"].as_i64())
                    .or_else(|| trigger["anchor"].as_i64())
                    .and_then(|n| chrono::DateTime::from_timestamp(n, 0))
                    .map(|v| v.to_rfc3339_opts(chrono::SecondsFormat::Millis, true))
                    .unwrap_or_default();
                results.push(json!({"id":r["id"],"name":s["name"],"spaceId":s["spaceId"],"provider":s["options"]["runner"],
                    "model":s["options"]["model"],"effort":s["options"]["effort"],"prompt":s["prompt"],"enabled":r["enabled"],
                    "location":"Mac","sessionId":s["sessionId"],"whenBusy":s["whenBusy"].as_str().unwrap_or("queue"),
                    "agentSettled":s["agentSettled"],"settledState":s["settledState"],"nextRun":next,"repeat":trigger["repeat"].as_str().unwrap_or("once"),
                    "scheduleKind":schedule,"intervalMinutes":trigger["minutes"],"cron":trigger["expr"].as_str().unwrap_or_default(),
                    "precheckCommand":s["precheck"]["command"].as_str().unwrap_or_default(),"precheckTimeoutSecs":s["precheck"]["timeoutSecs"].as_u64().unwrap_or(15),
                    "afterRoutine":trigger["parent"],"afterStatus":trigger["on"],"lastStatus":r["last"]["state"],"lastSession":r["last"]["sessionId"]}));
            }
        }
        Ok(Value::Array(results))
    }
    fn preferences(&self) -> Result<Value> {
        Ok(self
            .root
            .read("preferences")
            .map_err(|e| e.to_string())?
            .unwrap_or_default())
    }
    fn visible_bot(&self, id: &str) -> Result<()> {
        self.space(id)?;
        let bot: bool = self
            .db
            .query_row("SELECT kind='bot' FROM spaces WHERE id=?", [id], |r| {
                r.get(0)
            })
            .map_err(|_| "Choose a visible bot.")?;
        bot.then_some(())
            .ok_or_else(|| "Choose a visible bot.".into())
    }
    pub(super) fn tier_presets(&self) -> Result<Value> {
        let prefs = self.preferences()?;
        let saved = prefs["tierPresets"].as_array().cloned().unwrap_or_default();
        let named = saved
            .iter()
            .map(|preset| json!({"id":preset["id"],"name":preset["name"]}));
        let default = self.language().text("Default", "기본");
        let presets: Vec<Value> = std::iter::once(json!({"id":"default","name":default}))
            .chain(named)
            .collect();
        let assigned = prefs["botTierPresets"]
            .as_object()
            .cloned()
            .unwrap_or_default();
        let bots: serde_json::Map<String, Value> = assigned
            .into_iter()
            .filter(|(bot, _)| self.visible_bot(bot).is_ok())
            .filter(|(bot, _)| crate::workspace::tiers::assigned(&prefs, bot).is_some())
            .collect();
        Ok(json!({"presets":presets,"bots":bots}))
    }
    pub(super) fn assign_tier_preset(&self, args: &Value) -> Result<Value> {
        if args["operation"] != "assign" {
            return Err("Unsupported command".into());
        }
        let bots: Vec<String> = parse(args["bots"].clone())?;
        for bot in &bots {
            self.visible_bot(bot)?;
        }
        let preset = args["preset"].as_str().unwrap_or("default");
        let mut prefs = self.preferences()?;
        if !prefs.is_object() {
            prefs = json!({});
        }
        let known = preset == "default"
            || prefs["tierPresets"]
                .as_array()
                .is_some_and(|saved| saved.iter().any(|item| item["id"] == preset));
        if !known {
            return Err("Invalid request".into());
        }
        if !prefs["botTierPresets"].is_object() {
            prefs["botTierPresets"] = json!({});
        }
        for bot in bots {
            let assigned = prefs["botTierPresets"]
                .as_object_mut()
                .ok_or("Invalid request")?;
            if preset == "default" {
                assigned.remove(&bot);
            } else {
                assigned.insert(bot, json!(preset));
            }
        }
        self.root
            .write("preferences", &prefs)
            .map_err(|e| e.to_string())?;
        self.tier_presets()
    }
    pub(super) fn tiers(&self, args: &Value) -> Result<Value> {
        let mut defaults: Value = serde_json::from_str(include_str!(
            "../../../../desktop-ui/src/lib/tier-defaults.json"
        ))
        .map_err(|e| e.to_string())?;
        let prefs = self.preferences()?;
        let text = |key: &str| args[key].as_str().filter(|value| !value.is_empty());
        let chosen = match text("bot") {
            Some(bot) => {
                self.visible_bot(bot)?;
                crate::workspace::tiers::assigned(&prefs, bot)
            }
            None => text("preset").map(str::to_owned),
        };
        let prefs = crate::workspace::tiers::table(&prefs, chosen.as_deref());
        for (tier, providers) in defaults.as_object_mut().into_iter().flatten() {
            for (runner, selection) in providers.as_object_mut().into_iter().flatten() {
                let saved = &prefs["tiers"][tier][runner];
                if saved.is_object() {
                    *selection = json!({"model":saved["model"],"effort":saved["effort"]});
                    if let Some(fallback) = saved["fallback"].as_str() {
                        selection["fallback"] = json!(fallback);
                    }
                }
            }
            providers["preferred"] = json!(prefs["tierRunners"][tier].as_str().unwrap_or_default());
        }
        Ok(defaults)
    }
    pub(super) fn models(&self, args: &Value) -> Result<Value> {
        let runner = parse(args["provider"].clone())?;
        if let Some(app) = &self.host.app {
            if !super::super::isolated_profile() {
                return tauri::async_runtime::block_on(crate::usage::catalog::model_catalog(
                    app.state(),
                    runner,
                ))
                .and_then(|models| serde_json::to_value(models).map_err(crate::err));
            }
        }
        Ok(json!([]))
    }
}
