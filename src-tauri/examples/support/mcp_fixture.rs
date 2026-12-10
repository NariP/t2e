use serde_json::{json, Value};
use std::path::Path;
use t2e::artifacts::mcp::{dispatch, Runner};
#[derive(Default)]
pub struct Mcp {
    notes: bool,
    figma: Option<bool>,
}
impl Mcp {
    pub fn invoke(&mut self, root: &Path, args: &Value) -> Result<Value, String> {
        let runner: Runner =
            serde_json::from_value(args["runner"].clone()).map_err(|e| e.to_string())?;
        let op = serde_json::from_value(args["operation"].clone()).map_err(|e| e.to_string())?;
        let file = root.join("fixture-claude.json");
        if runner == Runner::Claude && !file.exists() {
            std::fs::write(&file,json!({"mcpServers":{"notes":{"type":"http","url":"https://notes.example.invalid/mcp","headers":{"Authorization":"fixture-credential"}},"local":{"type":"stdio","command":"never-spawn"}}}).to_string()).map_err(|e|e.to_string())?;
        }
        dispatch(&file, runner, op, |_, argv| {
            let row = |name: &str, url: &str, logged: bool| json!({"name":name,"transport":{"type":"streamable_http","url":url,"http_headers":{"Authorization":"fixture-credential"}},"auth_status":if logged{"o_auth"}else{"not_logged_in"}});
            match argv {
                ["mcp", "get", "notes"] => Ok(format!(
                    "Status: {}\nHidden: fixture-credential",
                    if self.notes {
                        "Connected"
                    } else {
                        "Needs authentication"
                    }
                )),
                ["mcp", "list", "--json"] => {
                    let mut rows = vec![row(
                        "notes",
                        "https://notes.example.invalid/mcp",
                        self.notes,
                    )];
                    if let Some(logged) = self.figma {
                        rows.push(row("figma", "https://mcp.figma.com/mcp", logged));
                    }
                    Ok(json!(rows).to_string())
                }
                ["mcp", "add", "figma", "--url", "https://mcp.figma.com/mcp"] => {
                    self.figma = Some(false);
                    Ok(String::new())
                }
                ["mcp", "login", "figma"] if self.figma.is_some() => {
                    self.figma = Some(true);
                    Ok(String::new())
                }
                ["mcp", "login", "notes"] => {
                    self.notes = true;
                    Ok(String::new())
                }
                _ => Err("Unexpected mock MCP operation".into()),
            }
        })
    }
}
