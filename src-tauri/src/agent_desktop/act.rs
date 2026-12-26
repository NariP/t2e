use super::{
    observation::{check_observed_app, error, prepare_snapshot},
    request::{BatchEntry, Change, Snapshot, TargetScope, HEADED},
    Call,
};
use serde_json::{json, Value};

const FOCUS_THE_CONTAINER: &str = "The key was not sent because this ref cannot take focus. For a row or cell, click it to select it, then press with the ref of the table or list that holds it.";
const BATCH_TIMEOUT_MS: u64 = 25_000;

pub(super) struct ActionOutcome {
    pub response: Value,
    pub invalidate_refs: bool,
    pub observed_scope: Option<TargetScope>,
}

fn entry(value: &Value, index: usize) -> Option<&Value> {
    value["data"]["results"]
        .as_array()?
        .iter()
        .find(|item| item["index"] == index)
}

fn succeeded(item: &Value) -> bool {
    item["execution"] == "completed" && item["ok"] == true
}

fn surface_key(surface: &Value) -> Option<(&str, Option<&str>)> {
    let kind = surface["type"].as_str()?;
    let kind = if kind == "context_menu" { "menu" } else { kind };
    Some((kind, surface["title"].as_str()))
}

fn active_surface<'a>(before: &Value, after: &'a Value) -> Option<&'a str> {
    let before = before["surfaces"].as_array();
    let after = after["surfaces"].as_array()?;
    let priority = ["alert", "sheet", "popover", "menu"];
    after
        .iter()
        .filter_map(surface_key)
        .filter_map(|key| {
            let rank = priority.iter().position(|kind| *kind == key.0)?;
            let existed = before
                .is_some_and(|items| items.iter().filter_map(surface_key).any(|old| old == key));
            Some((rank, existed, key.0))
        })
        .min()
        .map(|(_, _, kind)| kind)
}

fn observation_failure(error: Value) -> Value {
    json!({
        "ok":false, "error":error, "retryAction":"forbidden",
        "guidance":"The change already ran.\nDo not run the same action again.\nOnly check the current screen with snapshot or list_windows."
    })
}

pub(super) fn observation_result(
    value: Value,
    scope: &TargetScope,
    snapshot: &Snapshot,
    promoted_from: Option<&str>,
) -> (Value, Option<TargetScope>) {
    let mut value = prepare_snapshot(value);
    if value["ok"] != true {
        return (observation_failure(value["error"].take()), None);
    }
    if value["data"]["observation"]["status"] == "root_only" {
        return (
            observation_failure(
                json!({"code":"ROOT_ONLY","message":value["data"]["observation"]["guidance"]}),
            ),
            None,
        );
    }
    let mut data = value["data"].take();
    let actual = scope.observed(&data);
    data["ok"] = json!(true);
    data["mode"] = json!(snapshot.mode());
    data["surface"] = json!(scope.surface);
    data["snapshotId"] = data["snapshot_id"].take();
    data["refCount"] = data["ref_count"].take();
    let fields = data.as_object_mut().expect("snapshot data is an object");
    fields.remove("snapshot_id");
    fields.remove("ref_count");
    if let Some(surface) = promoted_from {
        data["promotedFrom"] = json!(surface);
    }
    (data, Some(actual))
}

fn stopped_error(batch: &Value) -> Value {
    let stopped = &batch["data"]["stopped"];
    let code = match stopped["reason"].as_str() {
        Some("deadline") => "TIMEOUT",
        Some("output_limit") => "OUTPUT_LIMIT",
        _ => "MISSING_BATCH_RESULT",
    };
    json!({"code":code, "message":"Could not confirm the result of the app control batch.", "stopped":stopped})
}

fn batch_args(scope: &TargetScope, entry: BatchEntry<'_>, snapshot: &Snapshot) -> Vec<String> {
    let surfaces = || BatchEntry::ListSurfaces {
        app: scope.app_target(),
    };
    let headed = entry.takes_the_pointer().then(|| HEADED.to_owned());
    let batch = [
        surfaces(),
        entry,
        surfaces(),
        BatchEntry::Snapshot(snapshot),
    ];
    let mut args: Vec<String> = headed.into_iter().collect();
    args.extend([
        "batch".into(),
        serde_json::to_string(&batch).expect("typed batch arguments serialize"),
        format!("--timeout-ms={BATCH_TIMEOUT_MS}"),
    ]);
    args
}

fn post_batch(
    batch: &Value,
    base: &TargetScope,
    snapshot: Snapshot,
    options: &Value,
    call: &Call<'_>,
) -> Result<(Value, Option<TargetScope>), String> {
    let Some(mut value) = entry(batch, 3).cloned() else {
        return Ok((observation_failure(stopped_error(batch)), None));
    };
    let baseline = entry(batch, 0).filter(|item| succeeded(item));
    let surfaces = entry(batch, 2).filter(|item| succeeded(item));
    if !succeeded(&value) && value["error"]["code"] != "WINDOW_NOT_FOUND" {
        return Ok((observation_failure(value["error"].take()), None));
    }

    let before = baseline.map_or(&Value::Null, |item| &item["data"]);
    let surface = surfaces
        .and_then(|after| active_surface(before, &after["data"]))
        .unwrap_or(base.surface.as_str());
    let mut target = base.clone();
    target.surface = surface.into();
    let promoted_from = (surface != base.surface).then_some(base.surface.as_str());
    let mut config = snapshot;
    if value["error"]["code"] == "WINDOW_NOT_FOUND" {
        target.window_id = None;
    }
    if promoted_from.is_some() || target.window_id != base.window_id {
        if let Some(rejection) = value.get_mut("data").and_then(check_observed_app) {
            return Ok((observation_failure(rejection["error"].clone()), None));
        }
        config = Snapshot::new(&target, options, None)?;
        value = call(&config.argv());
        if value["error"]["code"] == "WINDOW_NOT_FOUND" && target.window_id.take().is_some() {
            config = Snapshot::new(&target, options, None)?;
            value = call(&config.argv());
        }
    }
    Ok(observation_result(value, &target, &config, promoted_from))
}

fn failure(action: &str, mut error: Value, not_started: bool) -> ActionOutcome {
    if error.is_null() {
        error = super::unknown_result()["error"].clone();
    }
    let delivered = error["disposition"]["delivery"].as_str();
    let invalidate_refs = !not_started && delivered != Some("not_delivered");
    let mut response = json!({"ok":false, "command":action, "actionExecuted":false, "error":error});
    if invalidate_refs {
        response["retryAction"] = json!("forbidden");
    }
    ActionOutcome {
        response,
        invalidate_refs,
        observed_scope: None,
    }
}

fn executed(action: &str, data: Value, observation: (Value, Option<TargetScope>)) -> ActionOutcome {
    let (post, observed_scope) = observation;
    ActionOutcome {
        response: json!({"ok":true, "command":action, "actionExecuted":true, "data":data, "postObservation":post}),
        invalidate_refs: true,
        observed_scope,
    }
}

fn run_wait(
    action: &str,
    wait: &[String],
    scope: &TargetScope,
    options: &Value,
    call: &Call<'_>,
) -> Result<ActionOutcome, String> {
    let mut result = call(wait);
    if result["ok"] == true {
        let data = result
            .pointer_mut("/data/after_action")
            .map_or(Value::Null, Value::take);
        if !data.is_null() {
            let snapshot = Snapshot::new(scope, &json!({"observe":"full"}), None)?;
            return Ok(executed(
                action,
                data,
                observation_result(result, scope, &snapshot, None),
            ));
        }
        let snapshot = Snapshot::new(scope, options, None)?;
        let mut observation = call(&snapshot.argv());
        let mut resolved = scope.clone();
        if observation["error"]["code"] == "WINDOW_NOT_FOUND" && resolved.window_id.take().is_some()
        {
            observation = call(&Snapshot::new(&resolved, options, None)?.argv());
        }
        return Ok(executed(
            action,
            result["data"].take(),
            observation_result(observation, &resolved, &snapshot, None),
        ));
    }
    let data = result
        .pointer_mut("/error/details/after_action")
        .map_or(Value::Null, Value::take);
    let error = result["error"].take();
    if !data.is_null() {
        return Ok(executed(action, data, (observation_failure(error), None)));
    }
    Ok(failure(action, error, false))
}

pub(super) fn run_action(
    action: &str,
    change: Change<'_>,
    options: &Value,
    call: &Call<'_>,
) -> Result<ActionOutcome, String> {
    let scope = change.scope;
    let mut base = scope.clone();
    base.surface = "window".into();
    let snapshot = Snapshot::new(&base, options, None)?;
    if let Some(reference) = change.focus {
        let mut focused = call(&["focus".into(), "--".into(), reference.into()]);
        if focused["ok"] != true {
            let mut refused = failure(action, focused["error"].take(), true);
            refused.response["guidance"] = json!(FOCUS_THE_CONTAINER);
            return Ok(refused);
        }
    }
    if let Some(wait) = change.wait {
        return run_wait(action, &wait, &base, options, call);
    }
    let mut batch = call(&batch_args(scope, change.entry, &snapshot));
    if batch["ok"] != true {
        return Ok(failure(action, batch["error"].take(), false));
    }
    let outcome = if let Some(item) = entry(&batch, 1) {
        if succeeded(item) {
            let observation =
                post_batch(&batch, &base, snapshot, options, call).unwrap_or_else(|message| {
                    (
                        observation_failure(error("OBSERVATION_FAILED", &message)["error"].clone()),
                        None,
                    )
                });
            executed(action, item["data"].clone(), observation)
        } else {
            failure(
                action,
                item["error"].clone(),
                item["execution"] == "not_started",
            )
        }
    } else {
        let stopped = &batch["data"]["stopped"];
        let before_action = stopped["index"].as_u64().is_some_and(|i| i < 1)
            || stopped["after_index"] == 0
            || stopped["blocked_index"] == 0;
        let mut error = stopped_error(&batch);
        error["disposition"] = if before_action {
            json!({"delivery":"not_delivered","retry":"safe"})
        } else {
            json!({"delivery":"unknown","retry":"unsafe"})
        };
        failure(action, error, before_action)
    };
    Ok(outcome)
}
