use super::{field, Result, Rpc};
use crate::{
    storage, tickets,
    workspace::tools::{addon_drafts, connector_drafts},
};
use serde_json::Value;
use tauri::Manager;

impl Rpc<'_> {
    pub(super) fn workflow_card(&self, args: &Value) -> Result<Value> {
        let thread = field(args, "thread")?;
        self.session(thread)?;
        let req = &args["request"];
        let action = req["action"].as_str().unwrap_or("status");
        if !matches!(action, "status" | "list" | "flow") {
            self.write()?;
        }
        if let Some(org) = req["org"].as_str() {
            self.org(org)?;
        }
        if let Some(id) = req["runId"].as_str() {
            let org: String = self
                .db
                .query_row(
                    "SELECT org FROM workflow_runs WHERE id=? AND thread=?",
                    rusqlite::params![id, thread],
                    |r| r.get(0),
                )
                .map_err(|_| "Workflow run unavailable")?;
            self.org(&org)?;
        }
        let root = &self.root.0;
        crate::workspace::tools::workflows::user_call(root, thread, req, &|effect| {
            if let Some(app) = &self.host.app {
                crate::workspace::tools::workflows::notify(app, root, effect);
            }
        })
    }

    pub(super) fn card(&self, cmd: &str, args: &Value) -> Result<Value> {
        if !cmd.ends_with("_review") {
            self.write()?;
        }
        let root = &self.root.0;
        match cmd {
            "ticket_review" | "ticket_commit" | "ticket_cancel" => {
                let ticket = field(args, "ticket")?;
                let (thread, org, space): (String, String, String) = self
                    .db
                    .query_row(
                        "SELECT thread,org,space FROM tickets WHERE ticket=?",
                        [ticket],
                        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                    )
                    .map_err(|_| "Invalid request")?;
                if self.session(&thread)? != space || self.space(&space)? != org {
                    return Err("Outside device scope".into());
                }
                match cmd {
                    "ticket_review" => tickets::review(root, ticket),
                    "ticket_cancel" => tickets::cancel(root, ticket),
                    _ => {
                        if let Some(app) = &self.host.app {
                            return tickets::commit(
                                root,
                                &app.state::<crate::organizations::process::Processes>(),
                                ticket,
                            );
                        }
                        #[cfg(test)]
                        return tickets::commit(root, &Default::default(), ticket);
                        #[cfg(not(test))]
                        Err("Desktop unavailable".into())
                    }
                }
            }
            "storage_review" | "storage_clean_reviewed" => {
                if !self.shares_all()? {
                    return Err("Outside device scope".into());
                }
                let ticket = field(args, "ticket")?;
                let thread: String = self
                    .db
                    .query_row(
                        "SELECT thread FROM storage_reviews WHERE ticket=?",
                        [ticket],
                        |r| r.get(0),
                    )
                    .map_err(|_| "This cleanup review is no longer available. Review it again.")?;
                self.session(&thread)?;
                if cmd == "storage_review" {
                    return storage::review_items(root, ticket);
                }
                if let Some(app) = &self.host.app {
                    storage::storage_clean_reviewed(app.state(), app.state(), ticket.into())?;
                } else {
                    #[cfg(test)]
                    storage::clean_reviewed(root, ticket)?;
                    #[cfg(not(test))]
                    return Err("Desktop unavailable".into());
                }
                Ok(Value::Null)
            }
            _ => {
                let id = field(args, "id")?;
                let sql = if cmd.starts_with("connector_") {
                    "SELECT thread,org,project FROM connector_drafts WHERE id=?"
                } else {
                    "SELECT thread,org,project FROM addon_drafts WHERE id=?"
                };
                let (thread, org, project): (String, String, Option<String>) = self
                    .db
                    .query_row(sql, [id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
                    .map_err(|_| "Invalid request")?;
                let space = self.session(&thread)?;
                self.org(&org)?;
                if (space != "today" && self.space(&space)? != org)
                    || project.as_ref().is_some_and(|p| p != &space)
                {
                    return Err("Outside device scope".into());
                }
                if cmd == "connector_draft_review" {
                    return connector_drafts::review(root, id);
                }
                if cmd == "addon_draft_review" {
                    return addon_drafts::review(root, id);
                }
                let context = &args["context"];
                if context["organization"] != org
                    || context["project"].as_str() != project.as_deref()
                {
                    return Err("Outside device scope".into());
                }
                let decision = field(args, "decision")?;
                if cmd == "connector_draft_decide" {
                    connector_drafts::decide(root, id, decision, args["account"].as_str(), context)
                } else {
                    addon_drafts::decide(root, id, decision, context)
                }
            }
        }
    }
}
