use serde_json::{json, Value};
use std::path::Path;
use t2e::artifacts::mcp::{dispatch, Runner};
#[derive(Default)]
pub struct Mcp {
    notes: bool,
    figma: Option<bool>,
    claude_figma: bool,
}
const FIGMA: &str = "https://mcp.figma.com/mcp";
fn connection(signed_in: bool) -> String {
    format!(
        "Status: {}\nHidden: fixture-credential",
        if signed_in {
            "Connected"
        } else {
            "Needs authentication"
        }
    )
}
impl Mcp {
    pub fn sign_in(&mut self, server: &str) -> Result<(), String> {
        if server != "notes" {
            return Err("Unexpected mock MCP sign-in".into());
        }
        self.notes = true;
        Ok(())
    }
    pub fn invoke(&mut self, root: &Path, args: &Value) -> Result<Value, String> {
        let runner: Runner =
            serde_json::from_value(args["runner"].clone()).map_err(|e| e.to_string())?;
        let op = serde_json::from_value(args["operation"].clone()).map_err(|e| e.to_string())?;
        let file = root.join("fixture-claude.json");
        if runner == Runner::Claude && !file.exists() {
            std::fs::write(&file,json!({"mcpServers":{"notes":{"type":"http","url":"https://notes.example.invalid/mcp","headers":{"Authorization":"fixture-credential"}},"local":{"type":"stdio","command":"never-spawn"}}}).to_string()).map_err(|e|e.to_string())?;
        }
        dispatch(&file, runner, op, |runner, argv| {
            let row = |name: &str, url: &str, logged: bool| json!({"name":name,"transport":{"type":"streamable_http","url":url,"http_headers":{"Authorization":"fixture-credential"}},"auth_status":if logged{"o_auth"}else{"not_logged_in"}});
            match argv {
                ["mcp", "get", "notes"] => Ok(connection(self.notes)),
                ["mcp", "get", "figma"] if runner == Runner::Claude => {
                    Ok(connection(self.claude_figma))
                }
                ["mcp", "add", "--scope", "user", "--transport", "http", "figma", FIGMA]
                    if runner == Runner::Claude =>
                {
                    let mut settings: Value =
                        serde_json::from_slice(&std::fs::read(&file).map_err(|e| e.to_string())?)
                            .map_err(|e| e.to_string())?;
                    settings["mcpServers"]["figma"] = json!({"type":"http","url":FIGMA});
                    std::fs::write(&file, settings.to_string()).map_err(|e| e.to_string())?;
                    Ok(String::new())
                }
                ["mcp", "login", "figma"] if runner == Runner::Claude => {
                    self.claude_figma = true;
                    Ok(String::new())
                }
                ["mcp", "list", "--json"] => {
                    let mut rows = vec![row(
                        "notes",
                        "https://notes.example.invalid/mcp",
                        self.notes,
                    )];
                    if let Some(logged) = self.figma {
                        rows.push(row("figma", FIGMA, logged));
                    }
                    Ok(json!(rows).to_string())
                }
                ["mcp", "add", "figma", "--url", FIGMA] => {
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
