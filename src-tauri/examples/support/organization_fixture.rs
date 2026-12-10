use serde_json::{json, Value};
use std::path::Path;
use t2e::organizations::{
    env_import::Preview,
    git,
    vault::{self, WrappingKey},
};
use zeroize::Zeroizing;

pub struct TestKey;
impl WrappingKey for TestKey {
    fn load(&self, _: &Path, _: bool) -> Result<Zeroizing<Vec<u8>>, String> {
        Ok(Zeroizing::new(vec![91; 32]))
    }
}
pub fn invoke(
    root: &Path,
    current: &mut Option<Preview>,
    command: &str,
    args: &Value,
) -> Result<Value, String> {
    let string = |name: &str| args[name].as_str().ok_or_else(|| format!("Missing {name}"));
    match command {
        "project_github_account" => t2e::organizations::github_cli::inspect(
            &t2e::profile::ProfileRoot(root.to_owned()),
            string("thread")?,
            Path::new("/synthetic/gh"),
            |id| vault::read_secret(root, &TestKey, id),
            |cmd| {
                let env = cmd.get_envs().collect::<std::collections::HashMap<_, _>>();
                let value = env
                    .get(std::ffi::OsStr::new("GH_TOKEN"))
                    .and_then(|v| *v)
                    .and_then(|v| v.to_str())
                    .ok_or("Missing scoped GH token")?;
                let login = match value {
                    "synthetic-work" => "work-fixture",
                    "synthetic-repo" => "repo-fixture",
                    _ => return Err("Unexpected synthetic account".into()),
                };
                let args = cmd
                    .get_args()
                    .filter_map(|v| v.to_str())
                    .collect::<Vec<_>>();
                if args.first() != Some(&"api")
                    || !args.contains(&"github.com")
                    || !args.contains(&"graphql")
                    || !args.contains(&"owner=fixture")
                    || !args.contains(&"name=routed-project")
                    || args.iter().any(|a| a.contains("synthetic-"))
                {
                    return Err("Unexpected GitHub CLI command".into());
                }
                Ok(
                    json!({"data":{"viewer":{"login":login},"repository":{"nameWithOwner":"fixture/routed-project"}}}),
                )
            },
        ),
        "vault_control" => vault::control(root, &TestKey, string("action")?),
        "choose_env_credentials" | "choose_password_csv" => {
            let p = if command == "choose_password_csv" {
                Preview::open_csv(&root.join("import.csv"))?
            } else {
                Preview::open(&root.join("import.env"))?
            };
            let out = json!(p.summary());
            *current = Some(p);
            Ok(out)
        }
        "import_env_credentials" => {
            let ticket = string("ticket")?;
            let p = current
                .as_ref()
                .filter(|p| p.summary().ticket == ticket)
                .ok_or("Invalid fixture ticket")?;
            p.apply(
                root,
                &TestKey,
                &serde_json::from_value::<Vec<String>>(args["ids"].clone())
                    .map_err(|e| e.to_string())?,
            )?;
            Ok(Value::Null)
        }
        "store_key" => {
            vault::write_secret(root, &TestKey, string("id")?, string("value")?.as_bytes())?;
            Ok(Value::Null)
        }
        "choose_git_repository" => Ok(json!(root.join("test-repository"))),
        "apply_git_profile" => {
            let repo = root.join("test-repository");
            if Some(string("repository")?) != repo.to_str() {
                return Err("Unexpected fixture repository.".into());
            }
            git::write_identity(&repo, string("name")?, string("email")?)?;
            Ok(Value::Null)
        }
        _ => Err("Unknown fixture command.".into()),
    }
}
