use super::{field, number, parse, Engine, Result, Rpc, STANDARD};
use crate::storage::{creative, media, outputs, project_host};
use serde_json::{json, Value};

impl Rpc<'_> {
    pub(super) fn generation(&self, cmd: &str, args: &Value) -> Result<Value> {
        match cmd {
            "creative_action" => {
                let action: creative::Action = parse(args["request"].clone())?;
                let (org, id) = action.target();
                self.org(org)?;
                if matches!(action, creative::Action::Engines { .. }) {
                    return Err("Invalid request".into());
                }
                if let Some(id) = id {
                    self.write()?;
                    let thread: String = self
                        .db
                        .query_row(
                            "SELECT thread_id AS thread FROM creative_jobs WHERE id=? AND org=?",
                            [id, org],
                            |r| r.get(0),
                        )
                        .map_err(|_| "Unknown generation")?;
                    self.session(&thread)?;
                }
                let mut result = creative::handle(&self.root, action)?;
                if let Some(rows) = result.as_array_mut() {
                    rows.retain(|row| {
                        self.session(row["sessionId"].as_str().unwrap_or(""))
                            .is_ok()
                    });
                }
                Ok(result)
            }
            "creative_index" => {
                let org = field(args, "organization")?;
                if org != creative::EVERY_ORGANIZATION {
                    self.org(org)?;
                } else if !self.shares_all()? {
                    return Ok(json!({"items":[],"total":0,"unavailable":[]}));
                }
                let mut result = creative::results(
                    &self.root,
                    org,
                    args["search"].as_str().unwrap_or(""),
                    parse(args["offset"].clone())?,
                    args["thread"].as_str(),
                    args["kind"].as_str(),
                )?;
                let mut items = result["items"].take();
                if let Some(rows) = items.as_array_mut() {
                    rows.retain(|row| {
                        if let Some(id) = row["thread"].as_str() {
                            return self.session(id).is_ok();
                        }
                        self.space(row["source"]["project"].as_str().unwrap_or(""))
                            .is_ok()
                    });
                }
                Ok(json!({"items":items,"total":result["total"],"unavailable":[]}))
            }
            "media_chunk" => {
                let thread = field(args, "thread")?;
                self.session(thread)?;
                let data = media::read_chunk(
                    self.db,
                    thread,
                    field(args, "digest")?,
                    number(args, "index")?,
                )?;
                Ok(json!(STANDARD.encode(data)))
            }
            "output_chunk" => {
                let project = field(args, "project")?;
                self.space(project)?;
                let folder = project_host::project_folder(&self.root.0, project)?;
                let item: outputs::Output = parse(args["item"].clone())?;

                Ok(json!(STANDARD.encode(outputs::read_chunk(
                    &folder,
                    &item,
                    parse(args["index"].clone())?
                )?)))
            }
            _ => Err("Invalid request".into()),
        }
    }
}
