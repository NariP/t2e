use super::*;

fn job(folder: &Path, text: &str, input: Value) -> Job {
    let scratch = folder.join("scratch");
    Job {
        run: Uuid::new_v4(),
        source: serde_json::from_value(json!({"language":"node","source":text})).unwrap(),
        input,
        minutes: 1,
        folder: folder.to_owned(),
        process_home: folder.join("home"),
        scratch,
        home: None,
        test: false,
        display: crate::language::Language::English,
    }
}

fn run(job: &Job) -> Result<Value> {
    execute(job, &AtomicBool::new(false))
}

#[test]
fn a_result_stays_separate_from_a_noisy_log() {
    let temp = tempfile::tempdir().unwrap();
    let text = "export default ({n}) => { for (let i = 0; i < 20000; i++) console.log('{\"n\":' + i); return {n: n + 1, files: ['a.png']}; }";
    let value = run(&job(temp.path(), text, json!({"n":1}))).unwrap();
    assert_eq!(value["n"], 2);
    assert_eq!(value["files"][0], json!(temp.path().join("a.png")));
    let plain = run(&job(temp.path(), "export default () => 3", json!({}))).unwrap();
    assert_eq!(plain, json!({"value":3}));
}

#[test]
fn python_gets_the_same_values() {
    let temp = tempfile::tempdir().unwrap();
    let mut job = job(
        temp.path(),
        "def main(given):\n    print('log')\n    return {'sum': sum(given['n'])}\n",
        json!({"n":[3,4,5]}),
    );
    job.source.language = Language::Python;
    assert_eq!(run(&job).unwrap(), json!({"sum":12}));
}

#[test]
fn a_failure_shows_the_error_and_a_value_that_is_not_json_is_refused() {
    let temp = tempfile::tempdir().unwrap();
    let error = run(&job(
        temp.path(),
        "export default () => { throw new Error('no cuts left'); }",
        json!({}),
    ))
    .unwrap_err();
    assert!(error.contains("no cuts left"), "{error}");
    let error = run(&job(temp.path(), "export default () => 1n", json!({}))).unwrap_err();
    assert!(error.contains("BigInt"), "{error}");
}

#[test]
fn a_test_run_cannot_write_outside_or_reach_the_network() {
    let temp = tempfile::tempdir().unwrap();
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let text = "import fs from 'node:fs'; import net from 'node:net'; import os from 'node:os';
export default async ({port}) => {
  const attempt = (work) => { try { work(); return 'open'; } catch (e) { return e.code; } };
  const outside = attempt(() => fs.writeFileSync('outside.txt', 'x'));
  const inside = attempt(() => fs.writeFileSync(os.tmpdir() + '/inside.txt', 'x'));
  const network = await new Promise((done) => {
    const socket = net.connect(port, '127.0.0.1', () => { socket.destroy(); done('open'); });
    socket.on('error', (e) => done(e.code));
  });
  return {outside, inside, network};
}";
    let mut job = job(temp.path(), text, json!({"port":port}));
    let free = run(&job).unwrap();
    assert_eq!(
        free,
        json!({"outside":"open","inside":"open","network":"open"})
    );
    std::fs::remove_file(temp.path().join("outside.txt")).unwrap();
    job.test = true;
    let fenced = run(&job).unwrap();
    assert_eq!(fenced["inside"], "open");
    assert_eq!(fenced["outside"], "EPERM");
    assert_eq!(fenced["network"], "EPERM");
    assert!(!temp.path().join("outside.txt").exists());
}

#[test]
fn a_file_that_changed_after_it_was_reviewed_does_not_run() {
    let temp = tempfile::tempdir().unwrap();
    let file = temp.path().join("tool.mjs");
    std::fs::write(&file, "export default () => 1").unwrap();
    let mut job = job(temp.path(), "", json!({}));
    let (_, hash, _) = file_hash(temp.path(), "tool.mjs").unwrap();
    job.source.source = None;
    job.source.file = Some("tool.mjs".into());
    job.source.hash = Some(hash);
    assert_eq!(run(&job).unwrap(), json!({"value":1}));
    assert!(
        changed(temp.path(), &job.source, crate::language::Language::English)
            .unwrap()
            .is_none()
    );
    std::fs::write(&file, "export default () => 2").unwrap();
    assert!(run(&job).is_err());
    let (_, text) = changed(temp.path(), &job.source, crate::language::Language::English)
        .unwrap()
        .unwrap();
    assert_eq!(text, "export default () => 2");
    assert!(file_hash(temp.path(), "../elsewhere.mjs").is_err());
}

#[test]
fn stopping_a_run_ends_the_processes_its_code_started() {
    let temp = tempfile::tempdir().unwrap();
    let mark = temp.path().join("pid");
    let text = "import {spawn} from 'node:child_process'; import fs from 'node:fs';
export default ({mark}) => new Promise(() => {
  const child = spawn('/bin/sleep', ['60']);
  fs.writeFileSync(mark, String(child.pid));
})";
    let job = job(temp.path(), text, json!({"mark":mark}));
    let (id, owner) = (Uuid::new_v4(), job.run);
    start(id, job);
    let wait = |ready: &dyn Fn() -> bool| {
        crate::test_support::until_true("the code to reach the expected state", ready);
    };
    let pid = || {
        std::fs::read_to_string(&mark)
            .ok()
            .filter(|t| !t.is_empty())
    };
    wait(&|| pid().is_some());
    assert!(matches!(progress(id), Progress::Running));
    stop(Uuid::new_v4());
    assert!(matches!(progress(id), Progress::Running));
    stop(owner);
    wait(&|| matches!(progress(id), Progress::Lost));
    let pid = pid().unwrap();
    wait(&|| {
        !Command::new("/bin/kill")
            .args(["-0", &pid])
            .stderr(Stdio::null())
            .status()
            .unwrap()
            .success()
    });
}

#[test]
fn run_failures_follow_the_display_language() {
    let temp = tempfile::tempdir().unwrap();
    for (display, ended, missing) in [
        (
            crate::language::Language::English,
            "The code ended with an error.",
            "There is no code to run.",
        ),
        (
            crate::language::Language::Korean,
            "코드가 오류로 끝났어요.",
            "실행할 코드가 없어요.",
        ),
    ] {
        let mut failing = job(
            temp.path(),
            "export default () => { throw new Error('boom') }",
            json!({}),
        );
        failing.display = display;
        let error = run(&failing).unwrap_err();
        assert_eq!(error.lines().next(), Some(ended), "{error}");
        failing.source = serde_json::from_value(json!({"language":"node"})).unwrap();
        assert_eq!(run(&failing).unwrap_err(), missing);
    }
}
