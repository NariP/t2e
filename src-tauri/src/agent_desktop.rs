use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    io::Read,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{Mutex, OnceLock},
    time::{Duration, Instant},
};

static SNAPSHOTS: Mutex<Option<HashMap<String, HashSet<String>>>> = Mutex::new(None);
static BINARY: OnceLock<PathBuf> = OnceLock::new();

pub fn use_binary(path: PathBuf) {
    let _ = BINARY.set(path);
}
fn binary() -> Result<&'static Path, String> {
    BINARY
        .get()
        .map(PathBuf::as_path)
        .filter(|path| path.is_file())
        .ok_or_else(|| "Mac 앱 제어 도구가 앱에 없어요. 앱을 다시 빌드해 주세요.".into())
}

fn field<'a>(v: &'a Value, key: &str) -> Result<&'a str, String> {
    v[key]
        .as_str()
        .filter(|s| !s.is_empty() && !s.contains('\0'))
        .ok_or_else(|| format!("{key} 값이 필요해요."))
}
fn observe(action: &str) -> bool {
    ["status", "list_apps", "list_windows", "snapshot", "get"].contains(&action)
}
fn app_name(v: &Value) -> Result<&str, String> {
    let name = field(v, "app")?;
    if name.len() > 160
        || name.starts_with('-')
        || name.contains('/')
        || name.chars().any(char::is_control)
    {
        return Err("앱 이름을 확인해 주세요.".into());
    }
    let lowered = name.to_lowercase();
    if [
        "securityagent",
        "keychain access",
        "passwords",
        "system settings",
        "system preferences",
        "키체인 접근",
        "암호",
        "시스템 설정",
        "t2e",
        "티투이",
        "app.t2e.desktop",
        "t2e.dev",
        "app.t2e.desktop.dev",
    ]
    .contains(&lowered.as_str())
    {
        return Err("보안 설정과 비밀번호 승인은 직접 처리해 주세요.".into());
    }
    Ok(name)
}
fn reference(v: &Value, refs: &HashSet<String>) -> Result<String, String> {
    let r = field(v, "ref")?;
    if !refs.contains(r) {
        return Err("이 대화에서 새 snapshot을 읽고 반환된 ref를 사용해 주세요.".into());
    }
    Ok(r.into())
}
fn arguments(v: &Value, readonly: bool, refs: &HashSet<String>) -> Result<Vec<String>, String> {
    let action = v["action"].as_str().unwrap_or("status");
    if v.as_object().is_none_or(|o| {
        o.keys().any(|k| {
            ![
                "action",
                "app",
                "windowId",
                "ref",
                "text",
                "property",
                "direction",
                "amount",
                "surface",
                "depth",
                "skeleton",
            ]
            .contains(&k.as_str())
        })
    }) {
        return Err("지원하지 않는 앱 제어 옵션입니다.".into());
    }
    if readonly && !observe(action) {
        return Err("읽기 전용 대화에서는 Mac 앱을 조작할 수 없어요.".into());
    }
    let mut out = Vec::new();
    match action {
        "status" => out.push("status".into()),
        "list_apps" => out.push("list-apps".into()),
        "list_windows" => out.extend(["list-windows".into(), format!("--app={}", app_name(v)?)]),
        "snapshot" => {
            out.extend([
                "snapshot".into(),
                format!("--app={}", app_name(v)?),
                "--compact".into(),
                "--timeout-ms=8000".into(),
            ]);
            if let Some(id) = v["windowId"].as_str() {
                if !id
                    .strip_prefix("w-")
                    .is_some_and(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit()))
                {
                    return Err("list_windows에서 반환된 windowId를 사용하세요.".into());
                }
                out.push(format!("--window-id={id}"));
            }
            let depth = v["depth"].as_u64().unwrap_or(12);
            if !(1..=25).contains(&depth) {
                return Err("depth는 1~25입니다.".into());
            }
            out.push(format!("--max-depth={depth}"));
            let surface = v["surface"].as_str().unwrap_or("window");
            if !["window", "menu", "menubar", "sheet", "popover", "alert"].contains(&surface) {
                return Err("지원하지 않는 화면 종류입니다.".into());
            }
            out.push(format!("--surface={surface}"));
            if v["skeleton"].as_bool().unwrap_or(false) {
                if surface != "window" {
                    return Err("메뉴와 대화상자는 skeleton을 사용하지 마세요.".into());
                }
                out.push("--skeleton".into());
            }
        }
        "get" => {
            let property = v["property"].as_str().unwrap_or("text");
            if !["text", "value", "title", "bounds", "role", "states"].contains(&property) {
                return Err("지원하지 않는 속성입니다.".into());
            }
            out.extend([
                "get".into(),
                reference(v, refs)?,
                format!("--property={property}"),
            ]);
        }
        "click" | "check" | "uncheck" | "expand" | "collapse" => out.extend([
            action.into(),
            reference(v, refs)?,
            "--timeout-ms=5000".into(),
        ]),
        "set_value" | "type" | "select" => {
            let text = field(v, "text")?;
            if text.len() > 6000 {
                return Err("입력은 6000바이트 이하로 제한돼요.".into());
            }
            out.extend([
                if action == "set_value" {
                    "set-value"
                } else {
                    action
                }
                .into(),
                "--timeout-ms=5000".into(),
                "--".into(),
                reference(v, refs)?,
                text.into(),
            ]);
        }
        "scroll" => {
            let direction = v["direction"].as_str().unwrap_or("down");
            if !["up", "down", "left", "right"].contains(&direction) {
                return Err("스크롤 방향 오류".into());
            }
            let amount = v["amount"].as_u64().unwrap_or(3);
            if !(1..=20).contains(&amount) {
                return Err("스크롤 양은 1~20입니다.".into());
            }
            out.extend([
                "scroll".into(),
                reference(v, refs)?,
                format!("--direction={direction}"),
                format!("--amount={amount}"),
                "--timeout-ms=5000".into(),
            ]);
        }
        _ => return Err("지원하지 않는 Mac 앱 제어 동작입니다.".into()),
    }
    Ok(out)
}
fn collect_refs(v: &Value, refs: &mut HashSet<String>) {
    match v {
        Value::Object(o) => {
            if let Some(r) = o.get("ref_id").and_then(Value::as_str) {
                if r.starts_with('@') && r.len() < 100 {
                    refs.insert(r.into());
                }
            }
            for value in o.values() {
                collect_refs(value, refs)
            }
        }
        Value::Array(a) => {
            for value in a {
                collect_refs(value, refs)
            }
        }
        _ => {}
    }
}
fn annotate_snapshot(value: &mut Value) {
    if value["ok"] != true {
        return;
    }
    let data = &mut value["data"];
    let root_only = data["tree"]["role"] == "window"
        && data["tree"]["children"]
            .as_array()
            .is_none_or(Vec::is_empty)
        && data["ref_count"].as_u64() == Some(0);
    if root_only {
        data["complete"] = json!(false);
        data["observation"] = json!({"status":"root_only","guidance":"창 제목만 읽혔어요. 앱에 버튼이 없거나 조작할 수 없다는 뜻은 아니에요. list_windows로 대상 창을 확인하고, 실제로 열린 sheet·popover·menu가 있으면 그 surface를 읽으세요. 같은 창을 반복 조회하거나 depth만 늘리지 마세요. 읽기 실패가 계속되면 확인한 제한을 설명하고 가능한 다른 작업 경로를 사용하세요. 포커스를 빼앗는 입력으로 자동 전환하지 마세요."});
    } else if data["complete"] == false {
        data["observation"] = json!({"status":"partial","guidance":"화면 일부만 읽었어요. 반환되지 않은 대상이 없다고 단정하지 말고 필요한 창이나 surface를 좁혀 확인하세요."});
    }
}
pub(crate) fn invoke(
    binary: &Path,
    root: &Path,
    namespace: &str,
    args: &[String],
) -> Result<Value, String> {
    use std::os::unix::fs::PermissionsExt;
    let dir = root.join("agent-desktop");
    if dir
        .symlink_metadata()
        .is_ok_and(|m| m.file_type().is_symlink())
    {
        return Err("앱 제어 저장 경로 오류".into());
    }
    std::fs::create_dir_all(&dir).map_err(|_| "앱 제어 저장 폴더 오류")?;
    std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700))
        .map_err(|_| "앱 제어 저장 권한 오류")?;
    let mut command = Command::new(binary);
    for key in [
        "AGENT_DESKTOP_SESSION",
        "AGENT_DESKTOP_AGENT_ID",
        "AGENT_DESKTOP_MACOS_HELPER_PATH",
    ] {
        command.env_remove(key);
    }
    let mut child = command
        .env("AGENT_DESKTOP_HOME", &dir)
        .arg("--session")
        .arg(namespace)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| "Mac 앱 제어 도구를 실행하지 못했어요.")?;
    let stdout = child.stdout.take().unwrap();
    let reader = std::thread::spawn(move || {
        let mut bytes = Vec::new();
        let _ = stdout.take(1_048_577).read_to_end(&mut bytes);
        bytes
    });
    let deadline = Instant::now() + Duration::from_secs(20);
    let timed_out = loop {
        match child.try_wait() {
            Ok(Some(_)) => break false,
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(50)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                break true;
            }
        }
    };
    let bytes = reader.join().map_err(|_| "앱 제어 응답 읽기 오류")?;
    if timed_out || bytes.len() > 1_048_576 {
        return Ok(
            json!({"ok":false,"error":{"code":"UNKNOWN_RESULT","message":"시간 또는 출력 한도를 초과했어요. 상태를 새로 읽고 확인하세요. 자동 재시도하지 않습니다.","disposition":{"delivery":"unknown","retry":"unsafe"}}}),
        );
    }
    serde_json::from_slice(&bytes)
        .map_err(|_| "앱 제어 응답 형식 오류. 자동 재시도하지 마세요.".into())
}
pub fn run(
    root: &Path,
    org: &str,
    thread: &str,
    read_only: bool,
    args: &Value,
) -> Result<Value, String> {
    let binary = binary()?;
    let namespace = format!("{:x}", Sha256::digest(format!("{org}:{thread}").as_bytes()));
    let mut guard = SNAPSHOTS
        .try_lock()
        .map_err(|_| "다른 Mac 앱 제어 요청이 진행 중이에요.")?;
    let refs = guard
        .get_or_insert_with(HashMap::new)
        .entry(namespace.clone())
        .or_default();
    let action = args["action"].as_str().unwrap_or("status");
    let argv = arguments(args, read_only, refs)?;
    if action == "snapshot" {
        refs.clear();
    }
    let mut result = invoke(binary, root, &namespace, &argv);
    if action == "snapshot" {
        if let Ok(value) = &mut result {
            annotate_snapshot(value);
        }
    }
    if !observe(action) {
        refs.clear();
    }
    if let Ok(value) = &result {
        if action == "snapshot" && value["ok"] == true {
            collect_refs(&value["data"], refs);
        }
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn refuses_unknown_refs_extra_flags_and_readonly_mutation() {
        let empty = HashSet::new();
        assert!(arguments(&json!({"action":"click","ref":"@a:e1"}), false, &empty).is_err());
        let refs = HashSet::from(["@a:e1".into()]);
        assert!(arguments(&json!({"action":"click","ref":"@a:e1"}), true, &refs).is_err());
        assert!(arguments(&json!({"action":"status","headed":true}), false, &refs).is_err());
        assert!(arguments(
            &json!({"action":"snapshot","app":"SecurityAgent"}),
            false,
            &refs
        )
        .is_err());
        assert!(arguments(&json!({"action":"snapshot","app":"--headed"}), false, &refs).is_err());
        for blocked in [
            "t2e",
            "T2E",
            "티투이",
            "app.t2e.desktop",
            "t2e.dev",
            "t2e.Dev",
            "app.t2e.desktop.dev",
        ] {
            assert!(
                arguments(&json!({"action":"snapshot","app":blocked}), false, &refs).is_err(),
                "{blocked}"
            );
            assert!(
                arguments(
                    &json!({"action":"list_windows","app":blocked}),
                    false,
                    &refs
                )
                .is_err(),
                "{blocked}"
            );
        }
    }
    #[test]
    fn text_stays_a_single_literal_argument() {
        let refs = HashSet::from(["@a:e1".into()]);
        let text = "--headed $(touch /tmp/never) `no`";
        let args = arguments(
            &json!({"action":"set_value","ref":"@a:e1","text":text}),
            false,
            &refs,
        )
        .unwrap();
        assert_eq!(&args[2..], &["--", "@a:e1", text]);
    }
    #[test]
    fn only_refs_from_snapshot_are_registered() {
        let mut refs = HashSet::new();
        collect_refs(
            &json!({"nodes":[{"ref_id":"@s123:e2","text":"@fake:e1"},{"ref_id":"bad"}]}),
            &mut refs,
        );
        assert_eq!(refs, HashSet::from(["@s123:e2".into()]));
    }
    #[test]
    fn root_only_is_unknown_but_static_content_and_native_errors_are_preserved() {
        let mut root = json!({"ok":true,"data":{"complete":true,"ref_count":0,"tree":{"role":"window","name":"Any app"}}});
        annotate_snapshot(&mut root);
        assert_eq!(root["data"]["complete"], false);
        assert_eq!(root["data"]["observation"]["status"], "root_only");
        let mut content = json!({"ok":true,"data":{"complete":true,"ref_count":0,"tree":{"role":"window","children":[{"role":"text","name":"Read only content"}]}}});
        let original = content.clone();
        annotate_snapshot(&mut content);
        assert_eq!(content, original);
        let mut denied = json!({"ok":false,"error":{"code":"PERM_DENIED"}});
        let original = denied.clone();
        annotate_snapshot(&mut denied);
        assert_eq!(denied, original);
        let mut partial = json!({"ok":true,"data":{"complete":false,"ref_count":1,"tree":{"role":"window","children":[{"role":"button","ref_id":"@s:e1"}]}}});
        annotate_snapshot(&mut partial);
        assert_eq!(partial["data"]["observation"]["status"], "partial");
    }
}
