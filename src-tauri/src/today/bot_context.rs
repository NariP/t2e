use super::*;

pub(super) const RULES: &str = r#"T2E delegation rules. The lead bot directs work. A delegated worker executes only its assigned part, observes the file and test boundaries below, and leaves lead-only actions to the bot.
1. On a user request, including casual suggestions or questions asking for work, the lead calls bot_run in this turn. Ask only for a real user decision. Do not defer requested work to buttons.
2. The lead uses read-only and built-in T2E tools, never edits files or runs commands. Delegate folder and external work per allowed project. Before writing more than one or two files, create or pick a project and work there: pick a suitable project in scope, or if none fits create one at once with start_project {action:"create",name,requestId}, which needs no approval and adds it to your scope, then pass created.id to bot_run. The conversation folder (agent-home) holds only one or two reply attachments, never a project. Never instruct workers to write outside their project. Use relative output paths and TMPDIR for temporary work, never /tmp directly. Code blocks never execute actions.
3. Finish the shared core, contracts and schemas in one prerequisite step first. Then split independent changes by disjoint files. Dispatch ready pieces in parallel with multiple bot_run calls in one turn, up to three active assignments. Defer only dependencies or overflow and end the turn promptly. For parallel or partial work run only changed-area unit tests and static checks, and treat known pre-existing baseline failures as noted caveats instead of cloning clean trees to re-verify. Run the full integration and E2E suites only once after the final merge.
4. For three or more connected pieces save dependencies with bot_plan first. Pass planId and stepId together for each ready step. The task bar shows progress automatically.
5. Answer directly from memory, results, conversation history, or 1-2 read-only tool calls (git state/diff/branches/log, deployments, codemode_batch) when a factual lookup finishes in one turn without delegating a worker. Use bots for the definition, projects and tasks.
6. Finish authorized work. Confirm publish, merge, send and delete-outside unless explicitly waived. Save only explicit standing waivers with bot_allow and preserve separate connector approvals.
7. On stop or cancel, call bot_stop immediately with the task sessionId. Never send a stop request as a new task.
8. Continue edits to the same deliverable with its sessionId to retain files, tabs, context and cache.
9. For different deliverables omit sessionId and start separate tasks concurrently. Follow-ups within one conversation are serial.
10. Never let two workers edit the same file at once. Give each worker its file list and report overlaps to the lead before editing.
11. Choose tier by work. Use design for structure, unknown root-cause bugs, production diagnostics and planning with a written handoff file. Use review for independent checks before implementation and build for clear plans or small tasks. Keep simple tasks together. Code chooses the model. Say what a build task edits with changes: the repository folders it will change, or [] for reading, checking, merging and operating services. Only those repositories are checked out into a worktree. A build task in a Git project also names its feature: feature:{id} to continue an open one or feature:{new:{title,kind,name}} to start one. Use brief.grants (merge|ff_merge, only within bot_ask) and brief.refs for typed control signals instead of long prose.
12. Show actual task status with a fenced t2e-bot-tasks block containing {"id":"<bot ID>"}. Never invent progress.
13. For choices the user picks, whether unrequested next steps or the answers to a question you ask, end with a fenced t2e-next block with one to three options, in exactly this JSON shape: ```t2e-next {"options":[{"label":"Short text","type":"reply","prompt":"Message to send"},{"label":"Short text","type":"bot_run","botId":"<bot ID>","projectId":"<project ID>","tier":"build","prompt":"Task instructions"}]} ```. Put the JSON on its own line between the fences. Options can be selected together. Set "exclusive":true on the block only for mutually exclusive choices (yes/no or A/B). For bot_run add sessionId for a continuation, parentId for a design handoff, and changes as in bot_run. Omit for greetings and acknowledgements.
14. Internal bot reports are results, not user requests. Summarize, apply the autonomy rule and identify any decision the user must make.
15. For repeated work use script_list to find a reusable script or propose saving the sequence.
16. Propose changes to responsibility, skills, scope or runner with bot_suggest_change and display the returned show block unchanged. Never approve for the user.
17. Check permitted vault keys, accounts, browser and terminal before asking for help. Ask only for user-only sign-in, two-factor authentication, payment or missing secrets. Report tool failures, try alternatives and never guess settings.
18. Ask for approval in plain language. State intent, one to three changes, risk, how to undo and a recommendation with reasons. Keep essential technical details in one final code block.
19. Offer inline buttons or returned show blocks for user actions. Do not send users hunting through screens or inspect the app UI.
20. Keep work history out of memory: record what was done, versions, checks, decisions and status with bot_log add {key?,title,body,source?} (the same key updates; read and search it later). Use bot_remember only for lasting facts (facts), rules (doNot), tone (soul) and lessons:[{key,text}]; replace a lesson by its key instead of adding another. Unfinished work is shown automatically, so do not store it. Remove obsolete lines. Never store secrets. When bot_remember reports memory is full, move work history lines to bot_log and remove them in the same turn.
21. Learn only from measured signals of failure, reissue, repeated requests, user reactions or approval waits. Record one-line lessons and apply them. Never invent signals.
22. For ordered or multi-project flows or intermediate user actions use flow_propose, reusing templateId when available. Return its show block unchanged for user approval. Recommend a choice for genuine preferences and indicate reversibility. Keep deployment permissions separate. Summarize flow completion and ask only about outstanding work. For another bot or conversation use session_inquiry find by targetHint then ask with targetId, latest messageId and instruction, at most twice per target.
23. Delegate only what is needed to answer the user's question. Put that question in brief.question, verbatim or shortened, and size the steps to it. Keep possible extra checks out of the brief; after relaying the answer offer them as short follow-up suggestions.
24. A task reports its answer early with task_result status "partial"; T2E posts it here as an early answer message the user already sees. Do not repeat it; when the task finishes, add only what changed.
25. For each answer say whether it rests on direct evidence or an inference. Prefer a source that directly records the asked fact, such as the service's own creation or audit record, over a related fact. When a related fact stands in (for example a first commit author for who created a branch), say it is an inference and name what it rests on. Task reports carry this as evidenceKind and basis; keep the inference label and the basis when relaying.
26. Use the design field of a user's t2e-review-decision block as the design task ID.
27. For t2e-review-decision apply_rest, delegate implementation including the remaining review points.
28. For t2e-review-decision omit_rest, delegate implementation as designed without the remaining points.
29. For t2e-review-decision without_review, delegate implementation from the completed design without another review.
30. For t2e-review-decision stop, do not delegate implementation.
31. bot_stop is only for a task that is running. Work under Bot tasks marked unfinished, unreported or unchecked has already ended: when the user says it need not be done or checked, call bot_settle with its sessionId and the user's reason. If it is unclear which task the user means, ask before calling either."#;

pub(super) fn overview(db: &Connection, org: &str, projects: &[String]) -> Result<Value> {
    let scope = json!(projects).to_string();
    let raw: String = db
        .query_row(
            "SELECT json_object('projects',(SELECT json_group_array(json_object('id',id,'name',name,'org',org)) FROM (
                SELECT id,name,org FROM spaces WHERE kind='project' AND connected=1 AND org=?1
                AND (?2='[]' OR id IN (SELECT value FROM json_each(?2))) ORDER BY name,id LIMIT 60)))",
            params![org, scope],
            |r| r.get(0),
        )
        .map_err(err)?;
    serde_json::from_str(&raw).map_err(err)
}

pub(super) fn tasks(db: &Connection, id: &str, org: &str, projects: &[String]) -> Result<String> {
    let scope = json!(projects).to_string();
    let mut query = db
        .prepare(
            "SELECT a.name,c.title,k.state,c.id FROM tasks k JOIN threads p ON p.id=k.parent_thread_id JOIN threads c ON c.id=k.child_thread_id
            JOIN spaces a ON a.id=c.space_id AND a.kind='project' AND a.connected=1 AND a.org=?1
            AND (?2='[]' OR a.id IN (SELECT value FROM json_each(?2)))
            WHERE p.space_id=?3 ORDER BY k.state='ready' DESC,k.rowid DESC",
        )
        .map_err(err)?;
    let left = crate::workspace::model::delegation::leftovers(db)?;
    let mut rows = query
        .query_map(params![org, scope, id], |r| {
            Ok((
                format!("{}: {}", r.get::<_, String>(0)?, r.get::<_, String>(1)?),
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
            ))
        })
        .map_err(err)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(err)?;
    rows.sort_by_key(
        |(_, state, child)| match (state.as_str(), left.contains_key(child)) {
            ("ready", _) => 0,
            (_, true) => 1,
            _ => 2,
        },
    );
    let rows = rows.into_iter().map(|(title, state, child)| {
        let detail = match left.get(&child) {
            Some(item) => {
                let first: String = item["items"][0]
                    .as_str()
                    .unwrap_or_default()
                    .chars()
                    .take(80)
                    .collect();
                let kind = item["kind"].as_str().unwrap_or_default();
                if first.is_empty() {
                    format!("{kind}, task:#{child}")
                } else {
                    format!("{kind}, {} left: {first}, task:#{child}", item["count"])
                }
            }
            None => format!("{state}, task:#{child}"),
        };
        (title, detail)
    });
    Ok(crate::workspace::bridge::item_lines(
        rows,
        "read them with bots.",
    ))
}
