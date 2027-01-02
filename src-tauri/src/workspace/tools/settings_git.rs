use super::{approval, error, Language, Result, Store};
use serde_json::{json, Value};

pub(super) fn matches(key: &str) -> bool {
    matches!(key, "git.authors" | "git.default")
}

fn author(row: &Value) -> String {
    format!(
        "{} <{}>",
        row["name"].as_str().unwrap_or_default(),
        row["email"].as_str().unwrap_or_default()
    )
}

fn summary(git: &Value, org: &str, language: Language) -> Value {
    let authors: Vec<_> = git["profiles"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|p| p["org"] == org)
        .map(|p| json!({"id":p["id"],"name":p["name"],"email":p["email"]}))
        .collect();
    let default = git["bindings"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|b| b["org"] == org && b["repository"].is_null())
        .and_then(|b| authors.iter().find(|p| p["id"] == b["profile"]));
    let mut show = language.text("Git authors", "Git 작성자").to_owned();
    for row in &authors {
        show.push_str(&format!("\n- {}", author(row)));
    }
    let selected = default
        .map(author)
        .unwrap_or_else(|| language.text("None", "없음").into());
    show.push_str(&language.fill(
        "\nDefault Git author: {selected}",
        "\n기본 Git 작성자: {selected}",
        &[("selected", &selected)],
    ));
    json!({"authors":authors,"default":default.map(|p|&p["id"]),"show":show})
}

fn apply(git: &mut Value, org: &str, key: &str, raw: &str, language: Language) -> Result<String> {
    let invalid = language.text(
        "Choose a Git author from this organization.",
        "이 조직의 Git 작성자를 선택하세요.",
    );
    let unreadable = language.text(
        "Cannot read Git author settings.",
        "Git 작성자 설정을 읽을 수 없습니다.",
    );
    if key == "git.authors" {
        let action = language.text(
            "Choose whether to add or remove a Git author.",
            "Git 작성자 추가 또는 삭제를 선택하세요.",
        );
        let input: Value = serde_json::from_str(raw).map_err(|_| action)?;
        match input["action"].as_str() {
            Some("add") => {
                let name = input["name"].as_str().unwrap_or_default().trim();
                let email = input["email"].as_str().unwrap_or_default().trim();
                let valid_email = email.split_once('@').is_some_and(|(local, host)| {
                    !local.is_empty() && !host.is_empty() && !host.contains('@')
                });
                if name.is_empty()
                    || name.contains(['\r', '\n', '<', '>', '\0'])
                    || !valid_email
                    || email
                        .chars()
                        .any(|c| c.is_whitespace() || matches!(c, '<' | '>' | '\0'))
                {
                    return Err(language
                        .text(
                            "Enter a valid Git author name and email.",
                            "올바른 Git 작성자 이름과 이메일을 입력하세요.",
                        )
                        .into());
                }
                let row = json!({"id":uuid::Uuid::new_v4().to_string(),"org":org,"name":name,"email":email});
                let label = author(&row);
                git["profiles"].as_array_mut().ok_or(unreadable)?.push(row);
                return Ok(language.fill(
                    "Add Git author {label}",
                    "Git 작성자 {label} 추가",
                    &[("label", &label)],
                ));
            }
            Some("remove") => {
                let id = input["id"]
                    .as_str()
                    .filter(|id| !id.is_empty())
                    .ok_or(invalid)?;
                let profiles = git["profiles"].as_array_mut().ok_or(unreadable)?;
                let index = profiles
                    .iter()
                    .position(|p| p["org"] == org && p["id"] == id)
                    .ok_or(invalid)?;
                let label = author(&profiles.remove(index));
                git["bindings"]
                    .as_array_mut()
                    .ok_or(unreadable)?
                    .retain(|b| b["org"] != org || b["profile"] != id);
                return Ok(language.fill(
                    "Remove Git author {label} and its bindings",
                    "Git 작성자 {label} 및 연결된 지정 삭제",
                    &[("label", &label)],
                ));
            }
            _ => return Err(action.into()),
        }
    }
    let profile = git["profiles"]
        .as_array()
        .and_then(|rows| rows.iter().find(|p| p["org"] == org && p["id"] == raw))
        .ok_or(invalid)?;
    let label = author(profile);
    let bindings = git["bindings"].as_array_mut().ok_or(unreadable)?;
    bindings.retain(|b| b["org"] != org || !b["repository"].is_null());
    bindings.push(json!({"org":org,"repository":null,"profile":raw}));
    Ok(language.fill(
        "Set {label} as the default Git author",
        "{label}을 기본 Git 작성자로 지정",
        &[("label", &label)],
    ))
}

pub(super) fn call(
    store: &mut Store<impl Fn() -> bool, impl FnMut(&std::path::Path, bool) -> Result<()>>,
    args: &Value,
    changes: &[(String, String)],
) -> Result<Value> {
    let ctx = store.ctx;
    let org = super::super::scope(ctx.db, ctx.thread)?.org;
    let language = store.language;
    let doc = &mut store.organizations;
    if store.hidden_orgs.contains(&org)
        || org.is_empty()
        || !doc["organizations"]
            .as_array()
            .is_some_and(|rows| rows.iter().any(|r| r["id"] == org))
    {
        return Err(language
            .text("Choose an organization first.", "먼저 조직을 선택하세요.")
            .into());
    }
    let git = &mut doc["git"];
    if changes.is_empty() {
        return Ok(summary(git, &org, language));
    }
    if ctx.read_only {
        return Err(language
            .text(
                "This conversation is read-only; it cannot change settings.",
                "읽기 전용 대화에서는 설정을 변경할 수 없습니다.",
            )
            .into());
    }
    let [(key, raw)] = changes else {
        return Err(language
            .text(
                "Change one Git setting at a time.",
                "Git 설정은 한 번에 하나씩 변경하세요.",
            )
            .into());
    };
    if !matches(key) {
        return Err(language
            .text(
                "Change Git settings separately.",
                "Git 설정은 따로 변경하세요.",
            )
            .into());
    }
    let call = json!([org, changes, &*git]).to_string();
    if git.is_null() {
        *git = json!({"profiles":[],"bindings":[]});
    }
    let details = apply(git, &org, key, raw, language)?;
    let request = approval::Ask {
        tool: "settings",
        call: &call,
        title: language
            .text("Change Git authors", "Git 작성자 변경")
            .into(),
        details: details.clone(),
        operation: "update",
    };
    if let Some(ask) = approval::granted(ctx, args, request)? {
        return Ok(ask);
    }
    let mut result = summary(git, &org, language);
    result["changed"] = json!([{"key":key,"applied":details}]);
    store.profile.write("organizations", doc).map_err(error)?;
    Ok(result)
}
