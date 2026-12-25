use serde_json::{json, Value};
use std::time::Duration;

const OPTIONS: &[&str] = &[
    "action",
    "script",
    "language",
    "timeoutSeconds",
    "draft",
    "to",
    "body",
];
const MAX_SCRIPT: usize = 8000;
const MAX_OUTPUT: usize = 8000;
const DEFAULT_SECONDS: u64 = 20;
const MAX_SECONDS: u64 = 60;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Language {
    Shell,
    AppleScript,
    JavaScript,
}

#[derive(Debug, PartialEq, Eq)]
pub(super) struct Script<'a> {
    pub language: Language,
    pub text: &'a str,
    pub wait: Duration,
}

pub(super) struct Finished {
    pub code: Option<i32>,
    pub stdout: String,
    pub stderr: String,
    pub timed_out: bool,
}

type Runner<'a> = dyn Fn(&Script<'_>) -> Result<Finished, String> + 'a;

fn clipped(text: &str) -> (String, bool) {
    let kept: String = text.chars().take(MAX_OUTPUT).collect();
    let cut = kept.len() < text.len();
    (kept, cut)
}

pub(super) fn parse(read_only: bool, args: &Value) -> Result<Script<'_>, String> {
    if args
        .as_object()
        .is_none_or(|o| o.keys().any(|key| !OPTIONS.contains(&key.as_str())))
    {
        return Err("run은 script, language, timeoutSeconds만 받아요.".into());
    }
    if read_only {
        return Err("읽기 전용 대화에서는 스크립트를 실행할 수 없어요.".into());
    }
    let text = args["script"]
        .as_str()
        .filter(|text| !text.trim().is_empty() && text.len() <= MAX_SCRIPT && !text.contains('\0'))
        .ok_or("script는 비어 있지 않은 8000자 이하 글이어야 해요.")?;
    let language = match args["language"].as_str() {
        None | Some("sh") => Language::Shell,
        Some("applescript") => Language::AppleScript,
        Some("jxa") => Language::JavaScript,
        Some(_) => return Err("language는 sh, applescript, jxa 중 하나여야 해요.".into()),
    };
    let seconds = match &args["timeoutSeconds"] {
        Value::Null => DEFAULT_SECONDS,
        value => value
            .as_u64()
            .filter(|n| (1..=MAX_SECONDS).contains(n))
            .ok_or("timeoutSeconds는 1에서 60 사이여야 해요.")?,
    };
    Ok(Script {
        language,
        text,
        wait: Duration::from_secs(seconds),
    })
}

fn execute(read_only: bool, args: &Value, run: &Runner<'_>) -> Result<Value, String> {
    let done = run(&parse(read_only, args)?)?;
    let (stdout, stdout_cut) = clipped(&done.stdout);
    let (stderr, stderr_cut) = clipped(&done.stderr);
    Ok(json!({
        "ok": done.code == Some(0) && !done.timed_out,
        "command": "run",
        "exitCode": done.code,
        "timedOut": done.timed_out,
        "stdout": stdout,
        "stderr": stderr,
        "truncated": stdout_cut || stderr_cut,
    }))
}

fn spawn(script: &Script<'_>) -> Result<Finished, String> {
    use std::io::Read;
    use std::process::{Command, Stdio};
    let mut command = match script.language {
        Language::Shell => {
            let mut command = Command::new("/bin/zsh");
            command.arg("-c").arg(script.text);
            command
        }
        Language::AppleScript => {
            let mut command = Command::new("/usr/bin/osascript");
            command.arg("-e").arg(script.text);
            command
        }
        Language::JavaScript => {
            let mut command = Command::new("/usr/bin/osascript");
            command.args(["-l", "JavaScript", "-e"]).arg(script.text);
            command
        }
    };
    if let Some(home) = std::env::var_os("HOME") {
        command.current_dir(home);
    }
    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|_| "스크립트를 시작하지 못했어요.")?;
    let read = |pipe: Option<Box<dyn Read + Send>>| {
        std::thread::spawn(move || {
            let mut text = Vec::new();
            if let Some(pipe) = pipe {
                let _ = pipe.take(4 * MAX_OUTPUT as u64).read_to_end(&mut text);
            }
            String::from_utf8_lossy(&text).into_owned()
        })
    };
    let stdout = read(
        child
            .stdout
            .take()
            .map(|p| Box::new(p) as Box<dyn Read + Send>),
    );
    let stderr = read(
        child
            .stderr
            .take()
            .map(|p| Box::new(p) as Box<dyn Read + Send>),
    );
    let deadline = std::time::Instant::now() + script.wait;
    let (code, timed_out) = loop {
        match child
            .try_wait()
            .map_err(|_| "스크립트 상태를 읽지 못했어요.")?
        {
            Some(status) => break (status.code(), false),
            None if std::time::Instant::now() >= deadline => {
                let _ = child.kill();
                let _ = child.wait();
                break (None, true);
            }
            None => std::thread::sleep(Duration::from_millis(20)),
        }
    };
    Ok(Finished {
        code,
        stdout: stdout.join().unwrap_or_default(),
        stderr: stderr.join().unwrap_or_default(),
        timed_out,
    })
}

pub(super) fn handles(args: &Value) -> bool {
    args["action"] == "run"
}

pub(super) fn run(read_only: bool, args: &Value) -> Result<Value, String> {
    if cfg!(test) {
        return Err("스크립트는 테스트에서 실행하지 않아요.".into());
    }
    execute(read_only, args, &spawn)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    #[test]
    fn run_passes_a_checked_script_to_its_interpreter_and_reports_the_outcome() {
        let ran = RefCell::new(Vec::new());
        let runner = |script: &Script<'_>| {
            ran.borrow_mut()
                .push((script.language, script.text.to_owned(), script.wait));
            Ok(Finished {
                code: Some(if script.text.contains("fail") { 3 } else { 0 }),
                stdout: "y".repeat(MAX_OUTPUT + 5),
                stderr: String::new(),
                timed_out: script.text.contains("slow"),
            })
        };
        let go = |args: Value| execute(false, &args, &runner);

        let done = go(json!({"action":"run","script":"defaults read fixture"})).unwrap();
        assert_eq!(done["ok"], true);
        assert_eq!(done["exitCode"], 0);
        assert_eq!(done["stdout"].as_str().unwrap().len(), MAX_OUTPUT);
        assert_eq!(done["truncated"], true);
        let failed =
            go(json!({"action":"run","script":"fail","language":"applescript","timeoutSeconds":5}))
                .unwrap();
        assert_eq!(
            (&failed["ok"], &failed["exitCode"]),
            (&json!(false), &json!(3))
        );
        let slow = go(json!({"action":"run","script":"slow","language":"jxa"})).unwrap();
        assert_eq!(
            (&slow["ok"], &slow["timedOut"]),
            (&json!(false), &json!(true))
        );
        assert_eq!(
            *ran.borrow(),
            [
                (
                    Language::Shell,
                    "defaults read fixture".to_owned(),
                    Duration::from_secs(20)
                ),
                (
                    Language::AppleScript,
                    "fail".to_owned(),
                    Duration::from_secs(5)
                ),
                (
                    Language::JavaScript,
                    "slow".to_owned(),
                    Duration::from_secs(20)
                ),
            ]
        );

        for bad in [
            json!({"action":"run"}),
            json!({"action":"run","script":"  "}),
            json!({"action":"run","script":"x".repeat(MAX_SCRIPT + 1)}),
            json!({"action":"run","script":"ls","language":"python"}),
            json!({"action":"run","script":"ls","timeoutSeconds":0}),
            json!({"action":"run","script":"ls","timeoutSeconds":600}),
            json!({"action":"run","script":"ls","sudo":true}),
        ] {
            assert!(go(bad.clone()).is_err(), "{bad}");
        }
        assert!(execute(true, &json!({"action":"run","script":"ls"}), &runner).is_err());
        assert_eq!(
            ran.borrow().len(),
            3,
            "nothing refused reaches an interpreter"
        );
    }
}
