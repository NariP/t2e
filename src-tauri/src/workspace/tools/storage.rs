use super::{Context, Result};
use serde_json::{json, Value};
pub(super) fn call(ctx: &Context, args: &Value) -> Result<Value> {
    match args["action"].as_str().unwrap_or("") {
        "report" => serde_json::to_value(crate::storage::report(ctx.root)?)
            .map_err(super::error),
        "preview" => {
            let selected: Vec<String> = args["selected"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|v| v.as_str().map(str::to_owned))
                .collect();
            let mut review = crate::storage::review(ctx.db, ctx.root, ctx.thread, &selected)?;
            let card = format!(
                "```t2e-storage\n{}\n```",
                json!({"ticket": review["ticket"]})
            );
            review["card"] = json!(card);
            review["instruction"] = json!("Put the card block in your reply exactly as given. The user reviews and approves the cleanup there; nothing is deleted before that.");
            Ok(review)
        }
        _ => Err("storage action is report or preview. Cleaning happens only when the user approves the preview card.".into()),
    }
}
