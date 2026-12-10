use super::*;
use std::{fs, os::unix::fs::PermissionsExt};
#[test]
fn app_server_emits_scoped_visible_deltas_before_turn_completion() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    let fake = root.join("codex-fixture");
    let db = crate::workspace::model::database(root).unwrap();
    fs::write(&fake,r#"#!/usr/bin/python3
import json,os,sys,time
def recv():return json.loads(sys.stdin.readline())
def send(v):print(json.dumps(v),flush=True)
def ack(r,result):send(dict(id=r['id'],result=result))
def get(name):
 r=recv();assert r['method']==name;return r
def note(method,**params):send(dict(method=method,params=params))
assert 'OPENAI_API_KEY' not in os.environ
ack(get('initialize'),{});get('initialized')
r=get('thread/start');assert r['params']['ephemeral'] and r['params']['sandbox']=='read-only' and r['params']['approvalPolicy']=='never';ack(r,{'thread':{'id':'t','ephemeral':True},'sandbox':{'type':'readOnly'},'model':'fixture-model'})
r=get('turn/start');p=r['params'];assert p['sandboxPolicy']['type']=='readOnly' and p['sandboxPolicy']['networkAccess']==False and p['input'][0]['text']=='hello' and p['effort']=='high';ack(r,{'turn':{'id':'u'}})
note('item/agentMessage/delta',threadId='other',turnId='u',itemId='a',delta='private')
note('item/agentMessage/delta',threadId='t',turnId='u',itemId='a',delta='visible ')
for _ in range(100):
 if os.path.exists('shown'):break
 time.sleep(.01)
else:sys.exit(7)
note('item/reasoning/textDelta',threadId='t',turnId='u',delta='private')
note('thread/tokenUsage/updated',threadId='t',turnId='u',tokenUsage={'last':{'totalTokens':14},'modelContextWindow':128})
note('item/agentMessage/delta',threadId='t',turnId='u',itemId='a',delta='reply')
note('item/completed',threadId='t',turnId='u',item={'type':'agentMessage','id':'a','text':'visible reply'})
note('turn/completed',threadId='t',turn={'id':'u','status':'completed'})
"#).unwrap();
    fs::set_permissions(&fake, fs::Permissions::from_mode(0o700)).unwrap();
    let mut cmd = Command::new(fake);
    cmd.current_dir(root)
        .env_clear()
        .env("OPENAI_API_KEY", "synthetic");
    let mut chunks = vec![];
    let out = chat(
        cmd,
        root,
        "hello",
        &[],
        "fixture-model",
        Some("high"),
        |_, text| {
            chunks.push(text.to_string());
            fs::write(root.join("shown"), "").unwrap()
        },
    )
    .unwrap();
    assert_eq!(out.text, "visible reply");
    assert_eq!(chunks, ["visible ", "reply"]);
    assert_eq!(out.meter.window, Some(128));
    assert_eq!(out.meter.used, Some(14));
    assert_eq!(
        db.query_row("SELECT count(*) FROM threads", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        0
    );
}

#[test]
fn codex_only_selects_the_private_stream_with_no_user_or_project_configuration() {
    let tmp = tempfile::tempdir().unwrap();
    let config = tmp.path().join("empty");
    let project = tmp.path().join("project");
    fs::create_dir(&config).unwrap();
    fs::create_dir(&project).unwrap();
    assert!(isolated_configs(&config, &project));
    fs::write(config.join("config.toml"), "").unwrap();
    assert!(!isolated_configs(&config, &project));
    fs::remove_file(config.join("config.toml")).unwrap();
    fs::create_dir(tmp.path().join(".codex")).unwrap();
    fs::write(tmp.path().join(".codex/hooks.json"), "{}").unwrap();
    assert!(!isolated_configs(&config, &project));
}
#[test]
fn a_lost_turn_acknowledgement_does_not_authorize_a_second_turn() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    let fake = root.join("runner");
    fs::write(
        &fake,
        r#"#!/usr/bin/python3
import json,sys
def get(method):
 r=json.loads(sys.stdin.readline());assert r["method"]==method;return r
def ack(r,v):print(json.dumps(dict(id=r["id"],result=v)),flush=True)
ack(get("initialize"),{});get("initialized")
ack(get("thread/start"),{"thread":{"id":"x","ephemeral":True},"sandbox":{"type":"readOnly"}})
get("turn/start")
with open("turns","a") as f:f.write("started")
"#,
    )
    .unwrap();
    fs::set_permissions(&fake, fs::Permissions::from_mode(0o700)).unwrap();
    let mut command = Command::new(fake);
    command.env_clear();
    assert!(matches!(
        chat(command, root, "synthetic", &[], "", None, |_, _| {}),
        Err(Error::Turn(_))
    ));
    assert_eq!(fs::read_to_string(root.join("turns")).unwrap(), "started");
}
