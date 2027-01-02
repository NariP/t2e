use super::request::{blocked_identity, is_blocked_app, running_identities, BLOCKED};
use super::session::collect_refs;
use serde_json::{json, Value};

pub(super) const MAX_SNAPSHOT_TREE_BYTES: usize = 32_768;

pub(super) fn error(code: &str, message: &str) -> Value {
    json!({"ok":false, "error":{"code":code, "message":message}})
}

pub(super) fn validate_app_response(mut value: Value) -> Value {
    let Some(data) = value.get_mut("data") else {
        return value;
    };
    if let Some(rejection) = check_observed_app(data) {
        return rejection;
    }
    if let Some(apps) = data.get_mut("apps").and_then(Value::as_array_mut) {
        apps.retain(|app| !blocked_identity(app));
    }
    if let Some(windows) = data.as_array_mut() {
        windows.retain_mut(|window| check_observed_app(window).is_none());
    }
    value
}

pub(super) const STARTED_GUIDANCE: &str = "The requested app may have handed its window to another app.\nDo not run the same launch again.\nRead the apps in startedApps with snapshot to check.";
const WINDOWLESS_GUIDANCE: &str = "This app is running but has no regular window.\nFloating bars and panels are not in the window list; read them with snapshot.";

fn started_at(app: &Value) -> Option<i64> {
    app["process_instance"]
        .as_str()?
        .split(':')
        .nth(1)?
        .parse()
        .ok()
}

pub(super) fn started_since(apps: &Value, since: i64) -> Vec<Value> {
    apps["data"]["apps"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|app| started_at(app).is_some_and(|at| at >= since))
        .take(8)
        .map(|app| json!({"name":app["name"],"bundle_id":app["bundle_id"],"presentation":app["presentation"]}))
        .collect()
}

pub(super) fn lists_no_windows(argv: &[String], value: &Value) -> bool {
    argv.first()
        .is_some_and(|command| command == "list-windows")
        && (value["error"]["code"] == "APP_NOT_FOUND"
            || value["data"].as_array().is_some_and(Vec::is_empty))
}

pub(super) fn running_without_windows(argv: &[String], apps: &Value) -> Option<Value> {
    let target = argv.iter().find_map(|arg| arg.strip_prefix("--app="))?;
    let app = apps["data"]["apps"].as_array()?.iter().find(|app| {
        ["bundle_id", "name"].iter().any(|key| {
            app[*key]
                .as_str()
                .is_some_and(|v| v.eq_ignore_ascii_case(target))
        })
    })?;
    Some(json!({
        "ok": true,
        "command": "list-windows",
        "data": [],
        "runningWithoutWindows": {"name":app["name"],"bundle_id":app["bundle_id"],"presentation":app["presentation"]},
        "guidance": WINDOWLESS_GUIDANCE,
    }))
}

pub(super) fn check_observed_app(data: &mut Value) -> Option<Value> {
    let app = &data["app"];
    let name = app
        .as_str()
        .or_else(|| app["name"].as_str())
        .or_else(|| data["app_name"].as_str());
    if blocked_identity(app)
        || is_blocked_app(
            name.unwrap_or_default(),
            data["bundle_id"].as_str().unwrap_or_default(),
        )
    {
        return Some(error("APP_BLOCKED", BLOCKED));
    }
    if let Some(name) = name {
        let identities = running_identities(name);
        return apply_running_identities(data, &identities);
    }
    None
}

fn apply_running_identities(data: &mut Value, identities: &[Value]) -> Option<Value> {
    if identities.iter().any(blocked_identity) {
        return Some(error("APP_BLOCKED", BLOCKED));
    }
    if let Some(id) = unique_bundle(identities) {
        data["bundle_id"] = json!(id);
    }
    None
}

pub(super) fn unique_bundle(identities: &[Value]) -> Option<&str> {
    let mut regular = identities
        .iter()
        .filter(|app| app["activation_policy"] == "regular");
    if let Some(app) = regular.next() {
        if regular.next().is_none() {
            return app["bundle_id"].as_str().filter(|id| !id.is_empty());
        }
    }

    let mut candidates = identities
        .iter()
        .filter(|app| app["activation_policy"] != "prohibited");
    let id = candidates.next()?["bundle_id"]
        .as_str()
        .filter(|id| !id.is_empty())?;
    candidates.all(|app| app["bundle_id"] == id).then_some(id)
}

pub(super) fn paginate_get(value: &mut Value, offset: usize, max_chars: usize) {
    if value["ok"] != true {
        return;
    }
    let data = &mut value["data"];
    let Some(text) = data["value"].as_str() else {
        return;
    };
    let total = text.chars().count();
    let start = offset.min(total);
    let page: String = text.chars().skip(start).take(max_chars).collect();
    let next_offset = start + page.chars().count();
    data["value"] = json!(page);
    data["total_chars"] = json!(total);
    data["offset"] = json!(start);
    data["next_offset"] = json!((next_offset < total).then_some(next_offset));
    data["offset_warning"] =
        json!("Character offsets can shift between pages when the text updates.");
}

fn shorten(text: &mut String, limit: usize) -> Option<usize> {
    let count = text.chars().count();
    if count <= limit {
        return None;
    }
    let end = text.char_indices().nth(200).unwrap().0;
    let start = text.char_indices().nth(count - 300).unwrap().0;
    *text = format!(
        "{}\n… [{} characters omitted] …\n{}",
        &text[..end],
        count - 500,
        &text[start..]
    );
    Some(count)
}

fn truncate_field(value: &mut Value, field: &str) -> (usize, Option<usize>) {
    if [
        "ref_id",
        "role",
        "states",
        "id",
        "node_id",
        "identifier",
        "snapshot_id",
    ]
    .contains(&field)
    {
        return (0, None);
    }
    match value {
        Value::String(text) => {
            let total = shorten(text, if field == "description" { 1000 } else { 500 });
            (usize::from(total.is_some()), total)
        }
        Value::Array(items) => (
            items
                .iter_mut()
                .map(|item| truncate_field(item, field).0)
                .sum(),
            None,
        ),
        Value::Object(fields) => (
            fields
                .iter_mut()
                .map(|(name, value)| truncate_field(value, name).0)
                .sum(),
            None,
        ),
        _ => (0, None),
    }
}

fn truncate_tree_strings(node: &mut Value) -> usize {
    let Some(fields) = node.as_object_mut() else {
        return truncate_field(node, "").0;
    };
    let mut sizes = Vec::new();
    let mut count = 0;
    for (name, value) in fields.iter_mut() {
        if name == "children" {
            if let Some(children) = value.as_array_mut() {
                count += children
                    .iter_mut()
                    .map(truncate_tree_strings)
                    .sum::<usize>();
                continue;
            }
        }
        let (truncated, total) = truncate_field(value, name);
        count += truncated;
        if truncated > 0 {
            sizes.push((name.clone(), total));
        }
    }
    if !sizes.is_empty() {
        let truncated_fields: Vec<_> = sizes.iter().map(|(field, _)| field.clone()).collect();
        fields.insert("truncated_fields".into(), json!(truncated_fields));
        for (field, total) in sizes {
            if let Some(total) = total {
                fields.insert(format!("{field}_total_chars"), json!(total));
            }
        }
        if let Some(reference) = fields.get("ref_id").and_then(Value::as_str) {
            let property = [("value", "value"), ("name", "title"), ("text", "text")]
                .into_iter()
                .find_map(|(field, property)| {
                    truncated_fields
                        .iter()
                        .any(|s| s == field)
                        .then_some(property)
                });
            let hint = if let Some(property) = property {
                json!({"action":"get", "ref":reference, "property":property, "offset":0, "maxChars":8000})
            } else {
                json!("Use get to read this element's text, title or value.")
            };
            fields.insert("read_full_hint".into(), hint);
        }
    }
    count
}

fn tree_depth(node: &Value) -> usize {
    node["children"]
        .as_array()
        .and_then(|items| items.iter().map(tree_depth).max())
        .map_or(0, |depth| depth + 1)
}

fn serialized_len(value: &Value) -> usize {
    serde_json::to_vec(value)
        .expect("JSON value is serializable")
        .len()
}

fn is_passive_leaf(node: &Value) -> bool {
    let role = node["role"].as_str().unwrap_or_default();
    let has_actions = node["actions"]
        .as_array()
        .is_some_and(|actions| !actions.is_empty());
    let passive = [
        "text",
        "statictext",
        "image",
        "separator",
        "heading",
        "group",
        "generic",
        "paragraph",
        "label",
        "description",
        "row",
        "list",
        "listitem",
    ]
    .contains(&role);
    let has_children = node["children"]
        .as_array()
        .is_some_and(|children| !children.is_empty());
    passive && !has_actions && !has_children
}

fn prune(node: &mut Value, depth: usize, passive_only: bool, excess: &mut usize) -> usize {
    let Some(children) = node.get_mut("children").and_then(Value::as_array_mut) else {
        return 0;
    };
    if depth > 1 {
        return children
            .iter_mut()
            .map(|child| prune(child, depth - 1, passive_only, excess))
            .sum();
    }
    let mut dropped = 0;
    children.retain(|child| {
        if *excess == 0 || (passive_only && !is_passive_leaf(child)) {
            return true;
        }
        *excess = excess.saturating_sub(serialized_len(child) + 1);
        dropped += 1;
        false
    });
    if dropped > 0 {
        if node["collapsed_children_count"].is_null() {
            *excess += 32;
        }
        node["collapsed_children_count"] = json!(
            node["collapsed_children_count"]
                .as_u64()
                .unwrap_or_default()
                + dropped
        );
    }
    dropped as usize
}

fn trim_to_budget(tree: &mut Value) -> Option<usize> {
    let mut excess = serialized_len(tree).saturating_sub(MAX_SNAPSHOT_TREE_BYTES);
    if excess == 0 {
        return None;
    }
    let mut dropped = 0;
    for passive_only in [true, false] {
        for depth in (1..=tree_depth(tree)).rev() {
            if excess == 0 {
                break;
            }
            dropped += prune(tree, depth, passive_only, &mut excess);
        }
        excess = serialized_len(tree).saturating_sub(MAX_SNAPSHOT_TREE_BYTES);
        if excess == 0 {
            return Some(dropped);
        }
    }
    let role = tree["role"]
        .as_str()
        .filter(|role| role.len() <= 64)
        .unwrap_or("unknown");
    *tree = json!({"role":role});
    Some(dropped)
}

const LONG_LIST: &str =
    "A long list returned only the rows on screen; children_count is its full length.";

fn has_rows_out_of_view(node: &Value) -> bool {
    let children = node["children"].as_array().map_or(&[][..], Vec::as_slice);
    (!children.is_empty() && node["children_count"].as_u64() > Some(children.len() as u64))
        || children.iter().any(has_rows_out_of_view)
}

pub(super) fn prepare_snapshot(value: Value) -> Value {
    let mut value = validate_app_response(value);
    if value["ok"] != true {
        return value;
    }
    let data = &mut value["data"];
    if !data["tree"].is_object() {
        return error("INVALID_OBSERVATION", "Could not read the screen tree.");
    }
    let tree = &mut data["tree"];
    let truncated_strings = truncate_tree_strings(tree);
    let dropped_leaves = trim_to_budget(tree);
    let ref_count = collect_refs(tree).len();
    let root_only = tree["role"] == "window"
        && ref_count == 0
        && tree["children"].as_array().is_none_or(Vec::is_empty);
    data["ref_count"] = json!(ref_count);
    if truncated_strings > 0 {
        data["truncatedStrings"] = json!(truncated_strings);
    }
    if let Some(dropped) = dropped_leaves {
        data["complete"] = json!(false);
        data["droppedLeaves"] = json!(dropped);
        data["observation"] = json!({"status":"budget_trimmed","guidance":"The tree was trimmed to fit the output limit.\nNarrow the read with root or surface."});
    } else if root_only {
        data["complete"] = json!(false);
        data["observation"] = json!({"status":"root_only","guidance":"Only the window title was read.\nThis does not mean the app has no buttons or cannot be controlled.\nCheck the target window with list_windows.\nIf a sheet, popover or menu is actually open, read that surface.\nDo not query the same window again or only raise depth.\nIf reading keeps failing, explain the limit you found and use another available path.\nDo not switch to input that steals focus."});
    } else if data["complete"] == false && has_rows_out_of_view(&data["tree"]) {
        data["observation"] = json!({"status":"partial","guidance":LONG_LIST});
    } else if data["complete"] == false {
        data["observation"] = json!({"status":"partial","guidance":"Only part of the screen was read.\nDo not assume missing targets do not exist.\nNarrow to the window or surface you need."});
    }
    value
}

#[cfg(test)]
mod tests {
    use super::*;

    fn identity(policy: &str, bundle: &str) -> Value {
        json!({"name":"Fixture", "bundle_id":bundle, "activation_policy":policy})
    }

    #[test]
    fn unique_bundle_prefers_the_regular_app_among_same_name_helpers() {
        let apps = [
            identity("accessory", "example.accessory"),
            identity("regular", "example.regular"),
            identity("prohibited", "example.prohibited"),
        ];
        assert_eq!(unique_bundle(&apps), Some("example.regular"));
        assert_eq!(
            unique_bundle(&[apps[2].clone(), apps[0].clone()]),
            Some("example.accessory")
        );
        assert_eq!(unique_bundle(&[apps[2].clone()]), None);
    }

    #[test]
    fn a_blocked_live_helper_rejects_the_match_before_selecting_the_regular_app() {
        for policy in ["accessory", "prohibited"] {
            let regular = identity("regular", "example.regular");
            let blocked = identity(policy, "com.apple.Passwords");
            for matches in [
                [regular.clone(), blocked.clone()],
                [blocked.clone(), regular.clone()],
            ] {
                let mut data = json!({"app":"Fixture"});
                let rejection = apply_running_identities(&mut data, &matches).unwrap();
                assert_eq!(rejection["error"]["code"], "APP_BLOCKED");
                assert!(data["bundle_id"].is_null());
            }
        }
    }

    #[test]
    fn unique_bundle_preserves_ambiguity_and_the_shared_bundle_fallback() {
        let regular = identity("regular", "example.regular");
        let accessory = identity("accessory", "example.accessory");
        assert_eq!(
            unique_bundle(&[
                regular.clone(),
                identity("regular", "example.other"),
                accessory.clone()
            ]),
            None
        );
        assert_eq!(
            unique_bundle(&[accessory.clone(), identity("accessory", "example.other")]),
            None
        );
        assert_eq!(
            unique_bundle(&[regular.clone(), regular]),
            Some("example.regular")
        );
    }
}
