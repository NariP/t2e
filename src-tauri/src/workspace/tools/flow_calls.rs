use super::bot_calls::{parse, user_turn, writable};
use super::{Context, Result};
use crate::flows::{handle, Action};
use serde::Deserialize;
use serde_json::{json, Value};

fn show(id: &Value) -> Value {
    json!(format!("```t2e-flow\n{}\n```", json!({ "id": id })))
}
fn act(ctx: &Context, action: Value) -> Result<Value> {
    let action: Action = parse(&action)?;
    handle(ctx.root, ctx.thread, action, |_, _| {
        Err("A flow starts only from its card.".into())
    })
}
fn list(ctx: &Context) -> Result<Value> {
    let mut listing = act(ctx, json!({"op":"list"}))?;
    for flow in listing["flows"].as_array_mut().into_iter().flatten() {
        flow["show"] = show(&flow["id"]);
    }
    Ok(listing)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Template {
    template_id: String,
}
fn propose(ctx: &Context, args: &Value) -> Result<Value> {
    if ctx.read_only {
        return Err(
            "this is a read-only conversation, so it cannot propose or change anything.".into(),
        );
    }
    writable(ctx.db, ctx.thread)?;
    let id = uuid::Uuid::new_v4().to_string();
    let action = if args.get("templateId").is_some() {
        let input: Template = parse(args)?;
        json!({"op":"useTemplate","id":id,"source":input.template_id,"options":ctx.options})
    } else {
        json!({"op":"propose","id":id,"draft":args,"options":ctx.options})
    };
    act(ctx, action)?;
    Ok(json!({"flowId":id,"state":"draft","show":show(&json!(id))}))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Cancel {
    flow_id: String,
}
fn cancel(ctx: &Context, args: &Value) -> Result<Value> {
    if ctx.read_only {
        return Err(
            "this is a read-only conversation, so it cannot propose or change anything.".into(),
        );
    }
    let input: Cancel = parse(args)?;
    writable(ctx.db, ctx.thread)?;
    let listing = list(ctx)?;
    let flow = listing["flows"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|f| f["id"] == input.flow_id.as_str())
        .ok_or("flowId is not a flow of this conversation.")?;
    if flow["state"] != "draft" {
        return Err("only a draft that has not started can be discarded here. A started flow is stopped from its card.".into());
    }
    user_turn(ctx.db, ctx.thread)?;
    act(
        ctx,
        json!({"op":"cancel","id":flow["id"],"rev":flow["rev"]}),
    )?;
    Ok(json!({"flowId":input.flow_id,"state":"cancelled"}))
}

pub(super) fn call(ctx: &Context, action: &str, args: &Value) -> Result<Value> {
    match action {
        "flows" => list(ctx),
        "flow_propose" => propose(ctx, args),
        "flow_cancel" => cancel(ctx, args),
        _ => Err("this tool is not available.".into()),
    }
    .map_err(|e| format!("{action}: {e}"))
}
