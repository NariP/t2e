use super::{
    execution::HttpAction,
    manifest::{Action, Operation},
};
use serde_json::{json, Value};
const ORIGIN: &str = "https://api.github.com";
fn repo(path: &str) -> Option<String> {
    let mut s = path
        .strip_prefix("/repos/")?
        .strip_suffix("/pulls")?
        .split('/');
    let owner = s.next()?;
    let name = s.next()?;
    if s.next().is_some()
        || [owner, name].iter().any(|part| {
            part.is_empty()
                || *part == "."
                || *part == ".."
                || part.len() > 100
                || !part
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
        })
    {
        return None;
    }
    Some(format!("{owner}/{name}"))
}
pub fn allowed(base: &str, a: &Action) -> bool {
    base == ORIGIN
        && repo(&a.path).is_some()
        && matches!(
            (a.id.as_str(), &a.operation),
            ("pulls", Operation::Read) | ("change-base", Operation::Update)
        )
}
fn sha(v: &Value) -> Option<&str> {
    v.as_str()
        .filter(|s| s.len() == 40 && s.bytes().all(|b| b.is_ascii_hexdigit()))
}
fn branch(v: &Value) -> Option<&str> {
    v.as_str().filter(|s| {
        !s.is_empty()
            && s.len() <= 255
            && !s.starts_with('-')
            && !s.contains("..")
            && !s.contains("@{")
            && !s
                .chars()
                .any(|c| c.is_control() || c.is_whitespace() || "~^:?*[\\".contains(c))
    })
}
fn row(p: &Value, repo: &str) -> Option<Value> {
    if [
        &p["head"]["repo"]["full_name"],
        &p["base"]["repo"]["full_name"],
    ]
    .iter()
    .any(|v| !v.as_str().is_some_and(|s| s.eq_ignore_ascii_case(repo)))
    {
        return None;
    }
    Some(
        json!({"number":p["number"].as_u64()?,"title":p["title"].as_str()?,"state":p["state"].as_str()?,"merged":p["merged_at"].is_string(),"head":branch(&p["head"]["ref"])?,"headSha":sha(&p["head"]["sha"])?,"base":branch(&p["base"]["ref"])?,"baseSha":sha(&p["base"]["sha"])?}),
    )
}
pub fn run(
    req: &HttpAction,
    id: &str,
    args: &Value,
    send: &mut impl FnMut(&HttpAction) -> Result<Value, String>,
) -> Result<Value, String> {
    let repo = repo(req.url.path()).ok_or("Invalid GitHub repository endpoint.")?;
    let mut call = req.clone();
    call.body = None;
    call.method = "GET";
    match id {
        "pulls" => {
            let mut items = Vec::new();
            for page in 1..=10 {
                call.url
                    .set_query(Some(&format!("state=all&per_page=100&page={page}")));
                let result = send(&call)?;
                let list = result
                    .as_array()
                    .ok_or("GitHub pull request list is unavailable.")?;
                items.extend(list.iter().filter_map(|p| row(p, &repo)));
                if list.len() < 100 {
                    return Ok(Value::Array(items));
                }
            }
            Err("The repository returned more than 1,000 pull requests. Narrow the repository selection.".into())
        }
        "change-base" => {
            let number = args["number"]
                .as_u64()
                .filter(|n| *n > 0)
                .ok_or("Choose a pull request.")?;
            let new_base = branch(&args["base"]).ok_or("Choose the next base branch.")?;
            let previous = branch(&args["previous"]).ok_or("Review the previous base branch.")?;
            let expected = sha(&args["headSha"]).ok_or("Review the pushed head revision.")?;
            call.url
                .path_segments_mut()
                .map_err(|_| "Invalid GitHub address.")?
                .push(&number.to_string());
            let actual = row(&send(&call)?, &repo)
                .ok_or("The pull request is unavailable for this repository.")?;
            if actual["headSha"] != expected
                || actual["base"] != previous
                || actual["state"] != "open"
            {
                return Err("The pull request changed after review. Reload its stack before updating the base.".into());
            }
            call.method = "PATCH";
            call.body = Some(json!({"base":new_base}));
            let result = send(&call)?;
            row(&result, &repo).ok_or("GitHub did not return the updated pull request.".into())
        }
        _ => Err("Unknown GitHub pull request action.".into()),
    }
}
