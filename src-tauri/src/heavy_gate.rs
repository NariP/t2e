use serde_json::Value;
use std::{
    collections::BTreeMap,
    ffi::{OsStr, OsString},
    fs::{self, File, OpenOptions, TryLockError},
    io::{self, Write},
    os::unix::{fs::PermissionsExt, process::ExitStatusExt},
    path::{Path, PathBuf},
    process::Command,
    time::{Duration, Instant},
};

pub const GATE_FLAG: &str = "--t2e-heavy-gate";
pub const HELD: &str = "T2E_HEAVY_HELD";
pub const THREAD: &str = "T2E_HEAVY_THREAD";
pub fn waiting_activity(language: crate::language::Language) -> &'static str {
    language.text(
        "Waiting for another heavy task to finish…",
        "다른 무거운 작업이 끝나길 기다리는 중",
    )
}
const DECLARATION: &str = include_str!("../declarations/heavy-commands.json");
const MAX_SLOTS: usize = 8;
const MARKER: &str = ".t2e-heavy-gate";
const POLL: Duration = Duration::from_millis(200);

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Rule {
    pub program: String,
    pub patterns: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Rules {
    pub slots: usize,
    pub rules: Vec<Rule>,
}

pub struct Gate {
    pub exe: PathBuf,
    pub slots_dir: PathBuf,
}

fn word(text: &str, first: bool) -> bool {
    let mut chars = text.chars();
    chars.next().is_some_and(|c| c.is_ascii_alphanumeric())
        && chars.all(|c| {
            c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-') || (!first && c == ':')
        })
}

fn pattern(text: &str) -> bool {
    match text.strip_prefix("--").or_else(|| text.strip_prefix('-')) {
        Some(flag) => word(flag, true),
        None => word(text.strip_suffix('*').unwrap_or(text), false),
    }
}

pub fn parse_rule(text: &str) -> Result<Rule, String> {
    let mut words = text.split_whitespace();
    let program = words.next().ok_or("The rule is empty.")?;
    if !word(program, true) {
        return Err(format!("Check the program name: {program}"));
    }
    let patterns: Vec<String> = words.map(str::to_owned).collect();
    if let Some(bad) = patterns.iter().find(|p| !pattern(p)) {
        return Err(format!("Check the subcommand or option: {bad}"));
    }
    Ok(Rule {
        program: program.to_owned(),
        patterns,
    })
}

pub fn parse_rules(text: &str) -> Result<Vec<Rule>, String> {
    let rules = text
        .split([';', '\n'])
        .filter(|part| !part.trim().is_empty())
        .map(parse_rule)
        .collect::<Result<Vec<_>, _>>()?;
    if rules.is_empty() || rules.len() > 40 {
        return Err("Give between 1 and 40 rules.".into());
    }
    Ok(rules)
}

pub fn rules_text(rules: &[Rule]) -> String {
    rules
        .iter()
        .map(|rule| {
            std::iter::once(rule.program.as_str())
                .chain(rule.patterns.iter().map(String::as_str))
                .collect::<Vec<_>>()
                .join(" ")
        })
        .collect::<Vec<_>>()
        .join("; ")
}

fn listed(value: &Value) -> Option<Vec<Rule>> {
    let rows = value.as_array()?;
    let text: Vec<&str> = rows.iter().map(Value::as_str).collect::<Option<_>>()?;
    parse_rules(&text.join("\n")).ok()
}

impl Rules {
    pub fn declared() -> Self {
        let value: Value = serde_json::from_str(DECLARATION).unwrap_or_default();
        match (value["slots"].as_u64(), listed(&value["commands"])) {
            (Some(slots), Some(rules)) => Self {
                slots: (slots as usize).min(MAX_SLOTS),
                rules,
            },
            _ => Self {
                slots: 0,
                rules: vec![],
            },
        }
    }

    pub fn with_preferences(preferences: &Value) -> Self {
        let mut rules = Self::declared();
        if let Some(slots) = preferences["heavySlots"]
            .as_u64()
            .filter(|n| *n as usize <= MAX_SLOTS)
        {
            rules.slots = slots as usize;
        }
        if let Some(listed) = listed(&preferences["heavyCommands"]) {
            rules.rules = listed;
        }
        rules
    }

    pub fn for_profile(root: &Path) -> Self {
        let preferences = crate::profile::ProfileRoot(root.to_path_buf())
            .read("preferences")
            .ok()
            .flatten()
            .unwrap_or_default();
        Self::with_preferences(&preferences)
    }

    pub fn programs(&self) -> BTreeMap<&str, Option<Vec<&str>>> {
        let mut programs: BTreeMap<&str, Option<Vec<&str>>> = BTreeMap::new();
        for rule in &self.rules {
            let entry = programs
                .entry(rule.program.as_str())
                .or_insert_with(|| Some(vec![]));
            if rule.patterns.is_empty() {
                *entry = None;
            } else if let Some(list) = entry {
                list.extend(rule.patterns.iter().map(String::as_str));
            }
        }
        programs
    }

    #[cfg(test)]
    pub fn is_heavy(&self, program: &str, args: &[impl AsRef<OsStr>]) -> bool {
        let programs = self.programs();
        let Some(patterns) = programs.get(program) else {
            return false;
        };
        let Some(patterns) = patterns else {
            return true;
        };
        args.iter()
            .map(|arg| arg.as_ref().to_string_lossy())
            .take_while(|arg| arg != "--")
            .any(|arg| {
                patterns.iter().any(|p| match p.strip_suffix('*') {
                    Some(prefix) => arg.starts_with(prefix),
                    None => arg == *p,
                })
            })
    }
}

fn quote(path: &Path) -> String {
    format!("'{}'", path.to_string_lossy().replace('\'', r"'\''"))
}

fn script(
    program: &str,
    patterns: Option<&[&str]>,
    bin: &Path,
    gate: &Gate,
    slots: usize,
) -> String {
    let decide = match patterns {
        None => "if [ -z \"${T2E_HEAVY_HELD:-}\" ]; then h=1; fi\n".to_owned(),
        Some(patterns) => format!(
            "if [ -z \"${{T2E_HEAVY_HELD:-}}\" ]; then\nfor a in \"$@\"; do\ncase $a in\n--) break ;;\n{}) h=1; break ;;\nesac\ndone\nfi\n",
            patterns.join("|")
        ),
    };
    format!(
        "#!/bin/sh\nn={program}\ns={bin}\nh=\n{decide}r=\nset -f\no=$IFS\nIFS=:\nfor d in $PATH; do\nif [ \"$d\" != \"$s\" ] && [ -f \"$d/$n\" ] && [ -x \"$d/$n\" ] && ! [ \"$d/$n\" -ef \"$0\" ]; then r=$d/$n; break; fi\ndone\nIFS=$o\nset +f\nif [ -z \"$r\" ]; then printf '%s: command not found\\n' \"$n\" >&2; exit 127; fi\nif [ -n \"$h\" ] && [ -x {exe} ]; then exec {exe} {GATE_FLAG} {slots_dir} {slots} \"$r\" \"$@\"; fi\nexec \"$r\" \"$@\"\n",
        bin = quote(bin),
        exe = quote(&gate.exe),
        slots_dir = quote(&gate.slots_dir),
    )
}

fn write_if_changed(path: &Path, body: &str, mode: u32) -> io::Result<()> {
    if fs::read_to_string(path).is_ok_and(|old| old == body) {
        return Ok(());
    }
    let dir = path.parent().unwrap_or(Path::new("."));
    let mut pending = tempfile::NamedTempFile::new_in(dir)?;
    pending.write_all(body.as_bytes())?;
    fs::set_permissions(pending.path(), fs::Permissions::from_mode(mode))?;
    pending.persist(path).map_err(|e| e.error)?;
    Ok(())
}

pub fn install(root: &Path, rules: &Rules, gate: &Gate) -> io::Result<PathBuf> {
    let bin = root.join("bin");
    fs::create_dir_all(&bin)?;
    let programs = rules.programs();
    for (program, patterns) in &programs {
        let body = script(program, patterns.as_deref(), &bin, gate, rules.slots);
        write_if_changed(&bin.join(program), &body, 0o755)?;
    }
    write_if_changed(&bin.join(MARKER), "", 0o644)?;
    for entry in fs::read_dir(&bin)? {
        let name = entry?.file_name();
        let keep = name == MARKER
            || name.to_str().is_some_and(|n| n.starts_with(".tmp"))
            || name.to_str().is_some_and(|n| programs.contains_key(n));
        if !keep {
            let _ = fs::remove_file(bin.join(&name));
        }
    }
    write_if_changed(
        &root.join("env.sh"),
        &format!("PATH={}:\"$PATH\"\nexport PATH\n", quote(&bin)),
        0o644,
    )?;
    Ok(bin)
}

pub fn is_shim_dir(dir: &Path) -> bool {
    dir.join(MARKER).is_file()
}

fn explicit(cmd: &Command, key: &str) -> Option<Option<OsString>> {
    cmd.get_envs()
        .find(|(name, _)| *name == key)
        .map(|(_, value)| value.map(ToOwned::to_owned))
}

pub fn apply_with(
    cmd: &mut Command,
    root: &Path,
    rules: &Rules,
    gate: &Gate,
    thread: &str,
) -> io::Result<()> {
    if rules.slots == 0 || rules.rules.is_empty() {
        return Ok(());
    }
    let bin = install(root, rules, gate)?;
    let base = match explicit(cmd, "PATH") {
        Some(value) => value,
        None => std::env::var_os("PATH"),
    }
    .unwrap_or_default();
    let dirs =
        std::iter::once(bin.clone()).chain(std::env::split_paths(&base).filter(|dir| *dir != bin));
    cmd.env(
        "PATH",
        std::env::join_paths(dirs).map_err(io::Error::other)?,
    );
    cmd.env(THREAD, thread);
    let claude_env = match explicit(cmd, "CLAUDE_ENV_FILE") {
        Some(value) => value,
        None => std::env::var_os("CLAUDE_ENV_FILE"),
    };
    if claude_env.is_none_or(|v| v.is_empty()) {
        cmd.env("CLAUDE_ENV_FILE", root.join("env.sh"));
    }
    Ok(())
}

pub fn slots_dir() -> PathBuf {
    if cfg!(test) {
        return std::env::temp_dir().join(format!("t2e-heavy-gate-{}", std::process::id()));
    }
    if let Some(dir) = std::env::var_os("T2E_HEAVY_SLOTS_DIR").filter(|v| !v.is_empty()) {
        return dir.into();
    }
    match std::env::var_os("HOME").filter(|v| !v.is_empty()) {
        Some(home) => Path::new(&home).join("Library/Caches/t2e-heavy-gate"),
        None => std::env::temp_dir().join("t2e-heavy-gate"),
    }
}

pub fn apply(cmd: &mut Command, root: &Path, thread: &str) {
    if cfg!(test) {
        return;
    }
    let Ok(exe) = std::env::current_exe() else {
        return;
    };
    let gate = Gate {
        exe,
        slots_dir: slots_dir(),
    };
    let rules = Rules::for_profile(root);
    if let Err(reason) = apply_with(cmd, &root.join("heavy-gate"), &rules, &gate, thread) {
        eprintln!("Heavy command gate is unavailable: {reason}");
    }
}

pub struct Slot {
    _file: crate::file_lock::FileLock,
}

fn slot_file(dir: &Path, index: usize) -> io::Result<File> {
    OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(dir.join(format!("slot-{index}.lock")))
}

pub fn try_acquire(dir: &Path, slots: usize) -> io::Result<Option<Slot>> {
    fs::create_dir_all(dir)?;
    for index in 0..slots.min(MAX_SLOTS) {
        match crate::file_lock::FileLock::try_exclusive(slot_file(dir, index)?) {
            Ok(held) => {
                held.set_len(0)?;
                write!(&*held, "{}", std::process::id())?;
                return Ok(Some(Slot { _file: held }));
            }
            Err(TryLockError::WouldBlock) => continue,
            Err(TryLockError::Error(error)) => return Err(error),
        }
    }
    Ok(None)
}

pub fn busy(dir: &Path, slots: usize) -> usize {
    (0..slots.min(MAX_SLOTS))
        .filter(|index| {
            slot_file(dir, *index)
                .and_then(|file| crate::file_lock::is_held(&file))
                .unwrap_or(false)
        })
        .count()
}

pub fn acquire(
    dir: &Path,
    slots: usize,
    thread: Option<&str>,
    mut on_wait: impl FnMut(usize),
) -> io::Result<Slot> {
    let mut marker: Option<PathBuf> = None;
    loop {
        if let Some(slot) = try_acquire(dir, slots)? {
            if let Some(path) = marker {
                let _ = fs::remove_file(path);
            }
            return Ok(slot);
        }
        if marker.is_none() {
            let busy_when_it_started_waiting = busy(dir, slots);
            let waiting = dir.join("waiting");
            fs::create_dir_all(&waiting)?;
            let path = waiting.join(std::process::id().to_string());
            fs::write(&path, thread.unwrap_or(""))?;
            marker = Some(path);
            on_wait(busy_when_it_started_waiting);
        }
        std::thread::sleep(POLL);
    }
}

fn alive(pid: &str) -> bool {
    let Some(pid) = pid
        .parse::<i32>()
        .ok()
        .and_then(rustix::process::Pid::from_raw)
    else {
        return false;
    };
    matches!(
        rustix::process::test_kill_process(pid),
        Ok(()) | Err(rustix::io::Errno::PERM)
    )
}

pub fn waiting(dir: &Path, thread: &str) -> bool {
    let Ok(entries) = fs::read_dir(dir.join("waiting")) else {
        return false;
    };
    let mut found = false;
    for entry in entries.flatten() {
        let path = entry.path();
        if !entry.file_name().to_str().is_some_and(alive) {
            let _ = fs::remove_file(&path);
            continue;
        }
        if !thread.is_empty() && fs::read_to_string(&path).is_ok_and(|t| t == thread) {
            found = true;
        }
    }
    found
}

pub struct Watch {
    dir: PathBuf,
    next: Instant,
    shown: bool,
}

impl Watch {
    pub fn new() -> Self {
        Self::at(slots_dir())
    }

    pub fn at(dir: PathBuf) -> Self {
        Self {
            dir,
            next: Instant::now(),
            shown: false,
        }
    }

    pub fn started_waiting(&mut self, thread: &str) -> bool {
        if Instant::now() < self.next {
            return false;
        }
        self.next = Instant::now() + Duration::from_secs(1);
        let now = waiting(&self.dir, thread);
        let started = now && !self.shown;
        self.shown = now;
        started
    }
}

impl Default for Watch {
    fn default() -> Self {
        Self::new()
    }
}

fn exit_code(status: std::process::ExitStatus) -> i32 {
    status
        .code()
        .unwrap_or_else(|| 128 + status.signal().unwrap_or(0))
}

pub fn run(dir: &Path, slots: usize, real: &Path, args: &[OsString], thread: Option<&str>) -> i32 {
    let held = if std::env::var_os(HELD).is_some() || slots == 0 {
        None
    } else {
        let waiting = waiting_activity(crate::language::Language::English);
        match acquire(dir, slots, thread, |busy| {
            eprintln!("{waiting} ({busy}/{slots})")
        }) {
            Ok(slot) => Some(slot),
            Err(reason) => {
                eprintln!("{waiting}: {reason}");
                None
            }
        }
    };
    let status = Command::new(real).args(args).env(HELD, "1").status();
    drop(held);
    match status {
        Ok(status) => exit_code(status),
        Err(reason) => {
            eprintln!("{}: {reason}", real.display());
            127
        }
    }
}

pub fn headless() -> Option<i32> {
    let mut args = std::env::args_os().skip(1);
    if args.next().as_deref() != Some(OsStr::new(GATE_FLAG)) {
        return None;
    }
    let dir = args.next();
    let slots = args
        .next()
        .and_then(|v| v.into_string().ok())
        .and_then(|v| v.parse::<usize>().ok());
    let real = args.next();
    let rest: Vec<OsString> = args.collect();
    Some(match (dir, slots, real) {
        (Some(dir), Some(slots), Some(real)) => run(
            Path::new(&dir),
            slots,
            Path::new(&real),
            &rest,
            std::env::var(THREAD).ok().as_deref(),
        ),
        _ => {
            eprintln!("Usage: {GATE_FLAG} <slots-dir> <slots> <program> [args...]");
            2
        }
    })
}

#[cfg(test)]
#[path = "heavy_gate_tests.rs"]
mod tests;
