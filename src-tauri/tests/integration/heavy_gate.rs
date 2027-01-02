use std::{
    fs,
    io::Write,
    os::unix::fs::PermissionsExt,
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    time::{Duration, Instant},
};
use t2e::heavy_gate::{install, parse_rules, Gate, Rules};

const PATIENCE: Duration = Duration::from_secs(30);
const WAITING_LINE_THE_GATE_PRINTS_FOR_THE_AI: &str = "Waiting for another heavy task to finish…";

struct Lab {
    dir: tempfile::TempDir,
    bin: PathBuf,
    real: PathBuf,
}

fn executable(path: &Path, body: &str) {
    fs::write(path, body).unwrap();
    fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
}

fn lab(slots: usize) -> Lab {
    let dir = tempfile::tempdir().unwrap();
    let real = dir.path().join("real");
    let running = dir.path().join("running");
    fs::create_dir_all(&real).unwrap();
    fs::create_dir_all(&running).unwrap();
    executable(
        &real.join("cargo"),
        &format!(
            "#!/bin/sh\nrunning='{running}'\ntouch \"$running/$$\"\nls \"$running\" | wc -l | tr -d ' ' >> '{peak}'\nprintf '%s\\n' $$ >> '{pids}'\nwhile [ -n \"$FAKE_HOLD\" ] && [ ! -e '{release}' ]; do sleep 0.05; done\nrm -f \"$running/$$\"\nexit \"${{FAKE_EXIT:-0}}\"\n",
            running = running.display(),
            release = dir.path().join("release").display(),
            peak = dir.path().join("peak").display(),
            pids = dir.path().join("pids").display(),
        ),
    );
    executable(
        &real.join("pnpm"),
        "#!/bin/sh\ncargo build\nexit $(( $? + 1 ))\n",
    );
    executable(
        &real.join("tsc"),
        "#!/bin/sh\ncat\nprintf 'err\\n' >&2\nexit 3\n",
    );
    let rules = Rules {
        slots,
        rules: parse_rules("cargo build; pnpm test; tsc -b").unwrap(),
    };
    let bin = install(
        &dir.path().join("shim"),
        &rules,
        &Gate {
            exe: PathBuf::from(env!("CARGO_BIN_EXE_t2e")),
            slots_dir: dir.path().join("slots"),
        },
    )
    .unwrap();
    Lab { dir, bin, real }
}

impl Lab {
    fn command(&self, line: &str) -> Command {
        let mut words = line.split_whitespace();
        let mut cmd = Command::new(self.bin.join(words.next().unwrap()));
        cmd.args(words)
            .env_clear()
            .env(
                "PATH",
                std::env::join_paths([
                    self.bin.as_path(),
                    self.real.as_path(),
                    Path::new("/usr/bin"),
                    Path::new("/bin"),
                ])
                .unwrap(),
            )
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        cmd
    }

    fn peak(&self) -> usize {
        fs::read_to_string(self.dir.path().join("peak"))
            .unwrap_or_default()
            .lines()
            .map(|n| n.parse::<usize>().unwrap())
            .max()
            .unwrap_or(0)
    }

    fn until(&self, what: &str, ready: impl Fn() -> bool) {
        let limit = Instant::now() + PATIENCE;
        while !ready() {
            assert!(Instant::now() < limit, "still waiting for {what}");
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    fn waiting(&self) -> usize {
        fs::read_dir(self.dir.path().join("slots/waiting")).map_or(0, Iterator::count)
    }

    fn release(&self) {
        fs::write(self.dir.path().join("release"), "").unwrap();
    }

    fn started(&self) -> Vec<i32> {
        fs::read_to_string(self.dir.path().join("pids"))
            .unwrap_or_default()
            .lines()
            .map(|n| n.parse().unwrap())
            .collect()
    }
}

fn finish(child: Child) -> std::process::Output {
    let limit = Instant::now() + PATIENCE;
    let mut child = child;
    while child.try_wait().unwrap().is_none() {
        if Instant::now() > limit {
            let _ = child.kill();
            panic!("command did not finish within {PATIENCE:?}");
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    child.wait_with_output().unwrap()
}

#[test]
fn at_most_the_configured_number_of_heavy_commands_run_at_once() {
    let lab = lab(2);
    let children: Vec<Child> = (0..5)
        .map(|i| {
            lab.command("cargo build")
                .env("FAKE_EXIT", (10 + i).to_string())
                .env("FAKE_HOLD", "1")
                .spawn()
                .unwrap()
        })
        .collect();
    lab.until("both slots to fill and the rest to wait", || {
        lab.started().len() == 2 && lab.waiting() == 3
    });
    lab.release();
    let outputs: Vec<_> = children.into_iter().map(finish).collect();
    for (i, out) in outputs.iter().enumerate() {
        assert_eq!(out.status.code(), Some(10 + i as i32));
    }
    assert_eq!(lab.started().len(), 5);
    assert_eq!(lab.peak(), 2);
    let waited = outputs
        .iter()
        .filter(|o| {
            String::from_utf8_lossy(&o.stderr)
                .contains(&format!("{WAITING_LINE_THE_GATE_PRINTS_FOR_THE_AI} (2/2)"))
        })
        .count();
    assert_eq!(waited, 3, "a waiting command says so on stderr");
    for out in &outputs {
        let lines = String::from_utf8_lossy(&out.stderr)
            .lines()
            .filter(|l| l.contains(WAITING_LINE_THE_GATE_PRINTS_FOR_THE_AI))
            .count();
        assert!(lines <= 1, "the waiting line is printed once");
    }
}

#[test]
fn a_heavy_command_inside_a_held_slot_passes_through() {
    let lab = lab(1);
    let out = finish(
        lab.command("pnpm test")
            .env("FAKE_EXIT", "4")
            .spawn()
            .unwrap(),
    );
    assert_eq!(out.status.code(), Some(5));
    assert_eq!(lab.started().len(), 1);
    assert!(!String::from_utf8_lossy(&out.stderr).contains(WAITING_LINE_THE_GATE_PRINTS_FOR_THE_AI));
}

#[test]
fn a_slot_held_by_a_dead_gate_is_reclaimed() {
    let lab = lab(1);
    let holder = lab
        .command("cargo build")
        .env("FAKE_HOLD", "1")
        .spawn()
        .unwrap();
    lab.until("the holder to start its command", || {
        !lab.started().is_empty()
    });
    let mut holder = holder;
    holder.kill().unwrap();
    holder.wait().unwrap();
    let out = finish(lab.command("cargo build").spawn().unwrap());
    assert_eq!(out.status.code(), Some(0));
    lab.release();
    for pid in lab.started() {
        let _ = Command::new("/bin/kill")
            .arg(pid.to_string())
            .stderr(Stdio::null())
            .status();
    }
}

#[test]
fn exit_code_and_standard_streams_pass_through_unchanged() {
    let lab = lab(1);
    let mut child = lab.command("tsc -b").stdin(Stdio::piped()).spawn().unwrap();
    child
        .stdin
        .take()
        .unwrap()
        .write_all(b"line one\nline two\n")
        .unwrap();
    let out = finish(child);
    assert_eq!(out.status.code(), Some(3));
    assert_eq!(out.stdout, b"line one\nline two\n");
    assert_eq!(out.stderr, b"err\n");
}
