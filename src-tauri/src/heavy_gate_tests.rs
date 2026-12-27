use super::*;
use serde_json::json;
use std::{os::unix::fs::PermissionsExt, process::Stdio};

fn executable(path: &Path, body: &str) {
    fs::write(path, body).unwrap();
    fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
}

fn heavy(rules: &Rules, line: &str) -> bool {
    let mut words = line.split_whitespace();
    let program = words.next().unwrap();
    rules.is_heavy(program, &words.collect::<Vec<_>>())
}

#[test]
fn declared_rules_parse_and_allow_two_heavy_commands_at_once() {
    let rules = Rules::declared();
    assert_eq!(rules.slots, 2);
    let programs: Vec<_> = rules.programs().into_keys().collect();
    for name in [
        "bun",
        "cargo",
        "docker",
        "ffmpeg",
        "npm",
        "pnpm",
        "tsc",
        "vite",
        "xcodebuild",
        "yarn",
    ] {
        assert!(programs.contains(&name), "{name} is declared");
    }
}

#[test]
fn matcher_follows_the_declared_subcommands_and_flags() {
    let rules = Rules::declared();
    for line in [
        "cargo build",
        "cargo test --manifest-path src-tauri/Cargo.toml",
        "cargo +nightly clippy --all-targets",
        "cargo --locked run --example review",
        "pnpm test",
        "pnpm run verify:changed",
        "npm run build",
        "bun test",
        "vite build --outDir dist",
        "tsc -b",
        "tsc --build tsconfig.json",
        "xcodebuild -scheme App",
        "ffmpeg -i in.mov out.mp4",
        "docker build .",
    ] {
        assert!(heavy(&rules, line), "{line} is heavy");
    }
    for line in [
        "cargo --version",
        "cargo fmt --check",
        "cargo metadata",
        "cargo fmt -- build",
        "pnpm exec biome check src",
        "pnpm install --offline",
        "npm --version",
        "vite",
        "tsc --noEmit",
        "docker ps",
        "git build",
        "make test",
    ] {
        assert!(!heavy(&rules, line), "{line} is light");
    }
}

#[test]
fn rule_text_rejects_anything_that_is_not_a_plain_program_word_or_flag() {
    for bad in [
        "",
        "-x build",
        "cargo $(touch x)",
        "cargo b*d",
        "cargo 'build'",
        "../cargo build",
        "cargo build|test",
    ] {
        assert!(parse_rule(bad).is_err(), "{bad:?} is refused");
    }
    let rule = parse_rule("make all test:* -j").unwrap();
    assert_eq!(rule.program, "make");
    assert_eq!(rule.patterns, ["all", "test:*", "-j"]);
    let rules = parse_rules("make all;\n ffmpeg ; cargo build").unwrap();
    assert_eq!(rules_text(&rules), "make all; ffmpeg; cargo build");
}

#[test]
fn preferences_override_the_slot_count_and_the_rules() {
    let off = Rules::with_preferences(&json!({"heavySlots":0}));
    assert_eq!(off.slots, 0);
    let custom = Rules::with_preferences(&json!({"heavySlots":3,"heavyCommands":["make all"]}));
    assert_eq!(custom.slots, 3);
    assert!(heavy(&custom, "make all"));
    assert!(!heavy(&custom, "cargo build"));
    let broken = Rules::with_preferences(&json!({"heavySlots":99,"heavyCommands":["$(x)"]}));
    assert_eq!(broken, Rules::declared());
}

#[test]
fn a_slot_is_exclusive_until_its_holder_lets_go() {
    let dir = tempfile::tempdir().unwrap();
    let first = try_acquire(dir.path(), 1).unwrap().expect("free slot");
    assert!(try_acquire(dir.path(), 1).unwrap().is_none());
    assert_eq!(busy(dir.path(), 1), 1);
    drop(first);
    assert_eq!(busy(dir.path(), 1), 0);
    let again = try_acquire(dir.path(), 2).unwrap().expect("released slot");
    let second = try_acquire(dir.path(), 2).unwrap().expect("second slot");
    assert!(try_acquire(dir.path(), 2).unwrap().is_none());
    assert_eq!(busy(dir.path(), 2), 2);
    drop((again, second));
}

#[test]
fn a_released_slot_is_free_while_a_child_started_meanwhile_still_has_its_handle() {
    let dir = tempfile::tempdir().unwrap();
    let first = try_acquire(dir.path(), 1).unwrap().expect("free slot");
    let inherited_by_a_starting_child = first._file.try_clone().unwrap();
    drop(first);
    assert_eq!(busy(dir.path(), 1), 0);
    drop(try_acquire(dir.path(), 1).unwrap().expect("released slot"));
    drop(inherited_by_a_starting_child);
}

#[test]
fn acquire_reports_the_wait_once_and_leaves_a_marker_for_the_thread() {
    let dir = tempfile::tempdir().unwrap();
    let held = try_acquire(dir.path(), 1).unwrap().unwrap();
    let path = dir.path().to_owned();
    let waiter = std::thread::spawn(move || {
        let mut reports = Vec::new();
        let slot = acquire(&path, 1, Some("thread-a"), |busy| reports.push(busy)).unwrap();
        drop(slot);
        reports
    });
    crate::test_support::until_true("thread-a to queue", || waiting(dir.path(), "thread-a"));
    assert!(!waiting(dir.path(), "thread-b"));
    drop(held);
    assert_eq!(waiter.join().unwrap(), [1]);
    assert!(!waiting(dir.path(), "thread-a"));
}

#[test]
fn waiting_markers_of_dead_processes_are_removed() {
    let dir = tempfile::tempdir().unwrap();
    let mut child = Command::new("/bin/sh")
        .args(["-c", "exit 0"])
        .spawn()
        .unwrap();
    let dead = child.id();
    child.wait().unwrap();
    fs::create_dir_all(dir.path().join("waiting")).unwrap();
    let marker = dir.path().join("waiting").join(dead.to_string());
    fs::write(&marker, "thread-a").unwrap();
    assert!(!waiting(dir.path(), "thread-a"));
    assert!(!marker.exists());
}

struct Shims {
    _dir: tempfile::TempDir,
    bin: PathBuf,
    real: PathBuf,
    log: PathBuf,
}

fn shims(rules: &Rules) -> Shims {
    let dir = tempfile::tempdir().unwrap();
    let real = dir.path().join("real");
    fs::create_dir(&real).unwrap();
    let log = dir.path().join("gate.log");
    let gate = dir.path().join("gate");
    executable(
        &gate,
        &format!(
            "#!/bin/sh\nprintf 'gate %s\\n' \"$*\" >> '{}'\nshift 3\nexec \"$@\"\n",
            log.display()
        ),
    );
    for name in rules.programs().into_keys() {
        executable(
            &real.join(name),
            "#!/bin/sh\nprintf 'real %s\\n' \"$*\"\ncat\nexit 7\n",
        );
    }
    let bin = install(
        &dir.path().join("shim"),
        rules,
        &Gate {
            exe: gate,
            slots_dir: dir.path().join("slots"),
        },
    )
    .unwrap();
    Shims {
        _dir: dir,
        bin,
        real,
        log,
    }
}

fn call(s: &Shims, line: &str, env: &[(&str, &str)]) -> (bool, i32, String) {
    let mut words = line.split_whitespace();
    let program = words.next().unwrap();
    let _ = fs::remove_file(&s.log);
    let path = std::env::join_paths([
        &s.bin,
        &s.bin,
        &s.real,
        Path::new("/usr/bin"),
        Path::new("/bin"),
    ])
    .unwrap();
    let mut child = Command::new(program)
        .args(words)
        .env_clear()
        .env("PATH", path)
        .envs(env.iter().copied())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    child.stdin.take().unwrap().write_all(b"input\n").unwrap();
    let out = child.wait_with_output().unwrap();
    (
        s.log.exists(),
        out.status.code().unwrap(),
        String::from_utf8(out.stdout).unwrap(),
    )
}

#[test]
fn generated_shims_gate_exactly_what_the_matcher_calls_heavy() {
    let rules = Rules::declared();
    let s = shims(&rules);
    for line in [
        "cargo build",
        "cargo --version",
        "cargo fmt -- build",
        "pnpm run verify:changed",
        "pnpm exec biome check",
        "tsc -b",
        "tsc --noEmit",
        "ffmpeg -version",
        "docker ps",
        "vite build",
    ] {
        let (gated, code, out) = call(&s, line, &[]);
        assert_eq!(gated, heavy(&rules, line), "{line}");
        assert_eq!(code, 7, "{line} keeps the exit code");
        let args = line.split_once(' ').map_or("", |(_, rest)| rest);
        assert_eq!(
            out,
            format!("real {args}\ninput\n"),
            "{line} keeps its streams"
        );
    }
}

#[test]
fn shims_pass_nested_heavy_commands_straight_through() {
    let s = shims(&Rules::declared());
    let (gated, code, _) = call(&s, "cargo build", &[(HELD, "1")]);
    assert!(!gated);
    assert_eq!(code, 7);
}

#[test]
fn a_shim_without_a_real_program_behind_it_says_so() {
    let s = shims(&Rules::declared());
    fs::remove_file(s.real.join("ffmpeg")).unwrap();
    let out = Command::new(s.bin.join("ffmpeg"))
        .env_clear()
        .env("PATH", std::env::join_paths([&s.bin, &s.real]).unwrap())
        .output()
        .unwrap();
    assert_eq!(out.status.code(), Some(127));
    assert!(String::from_utf8_lossy(&out.stderr).contains("ffmpeg: command not found"));
}

#[test]
fn install_removes_shims_that_are_no_longer_declared() {
    let dir = tempfile::tempdir().unwrap();
    let gate = Gate {
        exe: dir.path().join("gate"),
        slots_dir: dir.path().join("slots"),
    };
    let bin = install(dir.path(), &Rules::declared(), &gate).unwrap();
    assert!(bin.join("cargo").exists());
    let only = Rules {
        slots: 2,
        rules: parse_rules("make all").unwrap(),
    };
    install(dir.path(), &only, &gate).unwrap();
    let names: Vec<_> = fs::read_dir(&bin)
        .unwrap()
        .map(|e| e.unwrap().file_name().into_string().unwrap())
        .filter(|n| !n.starts_with('.'))
        .collect();
    assert_eq!(names, ["make"]);
}

#[test]
fn apply_puts_the_shims_first_and_tells_claude_code_to_keep_them_first() {
    let dir = tempfile::tempdir().unwrap();
    let gate = Gate {
        exe: dir.path().join("gate"),
        slots_dir: dir.path().join("slots"),
    };
    let mut cmd = Command::new("node");
    cmd.env("PATH", "/opt/tools/bin:/usr/bin");
    apply_with(&mut cmd, dir.path(), &Rules::declared(), &gate, "thread-a").unwrap();
    let env: std::collections::HashMap<_, _> = cmd
        .get_envs()
        .map(|(k, v)| (k.to_owned(), v.map(ToOwned::to_owned)))
        .collect();
    let path = env[OsStr::new("PATH")].clone().unwrap();
    let dirs: Vec<_> = std::env::split_paths(&path).collect();
    assert_eq!(dirs[0], dir.path().join("bin"));
    assert_eq!(
        &dirs[1..],
        [Path::new("/opt/tools/bin"), Path::new("/usr/bin")]
    );
    assert_eq!(
        env[OsStr::new(THREAD)].as_deref(),
        Some(OsStr::new("thread-a"))
    );
    let file = PathBuf::from(env[OsStr::new("CLAUDE_ENV_FILE")].clone().unwrap());
    let sourced = Command::new("/bin/sh")
        .args(["-c", ". \"$1\"; printf %s \"$PATH\"", "sh"])
        .arg(&file)
        .env("PATH", "/usr/bin:/bin")
        .output()
        .unwrap();
    assert_eq!(
        String::from_utf8(sourced.stdout).unwrap(),
        format!("{}:/usr/bin:/bin", dir.path().join("bin").display())
    );
    assert!(is_shim_dir(&dir.path().join("bin")));
    assert!(!is_shim_dir(Path::new("/usr/bin")));

    let mut off = Command::new("node");
    off.env("PATH", "/usr/bin");
    let none = Rules {
        slots: 0,
        rules: Rules::declared().rules,
    };
    apply_with(&mut off, &dir.path().join("off"), &none, &gate, "thread-a").unwrap();
    assert_eq!(
        off.get_envs().find(|(k, _)| *k == "PATH").unwrap().1,
        Some(OsStr::new("/usr/bin"))
    );
    assert!(off.get_envs().all(|(k, _)| k != "CLAUDE_ENV_FILE"));
}

#[test]
fn a_caller_supplied_claude_env_file_is_left_alone() {
    let dir = tempfile::tempdir().unwrap();
    let gate = Gate {
        exe: dir.path().join("gate"),
        slots_dir: dir.path().join("slots"),
    };
    let mut cmd = Command::new("node");
    cmd.env("PATH", "/usr/bin")
        .env("CLAUDE_ENV_FILE", "/tmp/mine.sh");
    apply_with(&mut cmd, dir.path(), &Rules::declared(), &gate, "t").unwrap();
    assert_eq!(
        cmd.get_envs()
            .find(|(k, _)| *k == "CLAUDE_ENV_FILE")
            .unwrap()
            .1,
        Some(OsStr::new("/tmp/mine.sh"))
    );
}

#[test]
fn the_conversation_hears_about_each_wait_once() {
    let dir = tempfile::tempdir().unwrap();
    let marker = dir
        .path()
        .join("waiting")
        .join(std::process::id().to_string());
    fs::create_dir_all(marker.parent().unwrap()).unwrap();
    let mut watch = Watch::at(dir.path().to_owned());
    assert!(!watch.started_waiting("thread-a"));
    fs::write(&marker, "thread-a").unwrap();
    watch.next = Instant::now();
    assert!(watch.started_waiting("thread-a"));
    watch.next = Instant::now();
    assert!(!watch.started_waiting("thread-a"));
    assert!(!watch.started_waiting("thread-a"));
    fs::remove_file(&marker).unwrap();
    watch.next = Instant::now();
    assert!(!watch.started_waiting("thread-a"));
    fs::write(&marker, "thread-a").unwrap();
    watch.next = Instant::now();
    assert!(watch.started_waiting("thread-a"));
}

#[test]
fn rule_errors_go_to_the_ai_in_english_and_the_wait_shows_in_the_display_language() {
    assert_eq!(parse_rule("  ").unwrap_err(), "The rule is empty.");
    assert_eq!(
        parse_rule("cargo b*d").unwrap_err(),
        "Check the subcommand or option: b*d"
    );
    assert_eq!(
        parse_rules(";").unwrap_err(),
        "Give between 1 and 40 rules."
    );
    assert_eq!(
        waiting_activity(crate::language::Language::English),
        "Waiting for another heavy task to finish…"
    );
    assert_eq!(
        waiting_activity(crate::language::Language::Korean),
        "다른 무거운 작업이 끝나길 기다리는 중"
    );
}
