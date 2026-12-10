use serde_json::Value;
use std::collections::BTreeMap;
pub fn preview(input: Option<Value>) -> Result<(BTreeMap<String, String>, usize), String> {
    let Some(input) = input else {
        return Ok((BTreeMap::new(), 0));
    };
    let values = input
        .as_object()
        .ok_or("Expected a preferences object in this backup.")?;
    let mut mapped = BTreeMap::new();
    let mut skipped = 0;
    for (old, value) in values {
        let Some(raw) = value.as_str() else {
            skipped += 1;
            continue;
        };
        let pair = match old.as_str() {
            "my-agent.theme" if ["system", "dark", "light"].contains(&raw) => {
                Some(("ui.theme".into(), raw.to_owned()))
            }
            "my-agent.sidebar-collapsed" if ["true", "false"].contains(&raw) => {
                Some(("sidebar.collapsed".into(), raw.to_owned()))
            }
            "soffy.review.first" if ["claude", "codex"].contains(&raw) => {
                Some(("review.first".into(), raw.to_owned()))
            }
            "soffy.review.second" if ["claude", "codex"].contains(&raw) => {
                Some(("review.second".into(), raw.to_owned()))
            }
            "soffy.run-records.days" if raw.parse::<u16>().is_ok_and(|n| n <= 3650) => Some((
                "history.days".into(),
                raw.parse::<u16>().unwrap().to_string(),
            )),
            _ => old.strip_prefix("my-agent.").and_then(|k| {
                let (field, runner) = k.split_once('.')?;
                if !["claude", "codex", "gemini"].contains(&runner) {
                    return None;
                }
                if field == "model"
                    && raw.len() <= 128
                    && raw
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"-._:/".contains(&b))
                    && (raw.is_empty() || raw.as_bytes()[0].is_ascii_alphanumeric())
                    || field == "effort"
                        && [
                            "", "none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra",
                        ]
                        .contains(&raw)
                {
                    Some((
                        k.to_owned(),
                        if raw.is_empty() {
                            "default".into()
                        } else {
                            raw.into()
                        },
                    ))
                } else {
                    None
                }
            }),
        };
        if let Some((key, value)) = pair {
            mapped.insert(key, value);
        } else {
            skipped += 1;
        }
    }
    if mapped.contains_key("review.first")
        && mapped.get("review.first") == mapped.get("review.second")
    {
        mapped.remove("review.second");
        skipped += 1;
    }
    Ok((mapped, skipped))
}
