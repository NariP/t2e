use serde_json::{json, Value};
use std::path::Path;
use t2e::organizations::{
    env_import::Preview,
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
        _ => Err("Unknown fixture command.".into()),
    }
}
