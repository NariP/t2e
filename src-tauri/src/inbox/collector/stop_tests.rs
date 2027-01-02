use super::*;
use crate::process_guard::tests::{gone_soon, read_pid};
use std::process::{Child, Stdio};

const COLLECTOR: &str = "use Fcntl ':flock'; my $dir = $ARGV[0]; open(my $lock, '+>>', \"$dir/schema.lock\") or die; flock($lock, LOCK_SH) or die; my $ai = fork(); if (!$ai) { setpgrp(0, 0); $SIG{TERM} = 'IGNORE' if $ARGV[1] eq 'stubborn'; open(my $f, '>', \"$dir/ai.tmp\"); print $f \"$$\\n\"; close($f); rename(\"$dir/ai.tmp\", \"$dir/ai\"); sleep(600) while 1; } waitpid($ai, 0);";

pub(crate) struct Collector {
    child: Child,
    mark: String,
    ai: i32,
}

impl Collector {
    pub(crate) fn waiting_for_an_answer(root: &Path, manner: &str) -> Self {
        let mark = format!("{} {manner}", root.display());
        let child = Command::new("/usr/bin/perl")
            .args(["-e", COLLECTOR])
            .arg(root)
            .arg(manner)
            .stdin(Stdio::null())
            .spawn()
            .unwrap();
        let ai = read_pid(&root.join("ai"));
        Self { child, mark, ai }
    }

    pub(crate) fn stopper(&self) -> impl Fn() + 'static {
        let mark = self.mark.clone();
        move || stop_matching(|args| args.ends_with(&mark)).unwrap()
    }

    pub(crate) fn ended_with_its_ai_call(mut self) {
        assert!(!self.child.wait().unwrap().success());
        assert!(gone_soon(self.ai));
    }
}

impl Drop for Collector {
    fn drop(&mut self) {
        if matches!(self.child.try_wait(), Ok(None)) {
            let _ = kill_process_group(Pid::from_raw(self.ai).unwrap(), Signal::KILL);
            let _ = self.child.kill();
            let _ = self.child.wait();
        }
    }
}

#[test]
fn stopping_a_collector_also_ends_the_ai_call_it_waits_for() {
    for manner in ["polite", "stubborn"] {
        let root = tempfile::tempdir().unwrap();
        let bystander_root = tempfile::tempdir().unwrap();
        let collector = Collector::waiting_for_an_answer(root.path(), manner);
        let mut bystander = Collector::waiting_for_an_answer(bystander_root.path(), "polite");
        collector.stopper()();
        collector.ended_with_its_ai_call();
        assert!(bystander.child.try_wait().unwrap().is_none());
        bystander.stopper()();
        bystander.ended_with_its_ai_call();
    }
}

#[test]
fn only_the_collector_of_the_same_app_is_chosen() {
    let folder = tempfile::tempdir().unwrap();
    let contents = folder.path().join("t2e Dev.app/Contents");
    fs::create_dir_all(contents.join("MacOS")).unwrap();
    fs::write(
        contents.join("Info.plist"),
        "<key>CFBundleIdentifier</key><string>app.t2e.desktop.dev</string>",
    )
    .unwrap();
    fs::create_dir_all(folder.path().join("t2e.app/Contents/MacOS")).unwrap();
    let dev = contents.join("MacOS/t2e");
    let release = folder.path().join("t2e.app/Contents/MacOS/t2e");
    for program in [&dev, &release] {
        fs::write(program, "").unwrap();
    }
    let (dev, release) = (dev.display().to_string(), release.display().to_string());
    for (args, bundle, chosen) in [
        (
            format!("{dev} --collect-notifications"),
            "app.t2e.desktop.dev",
            true,
        ),
        (
            format!("{dev} --collect-notifications"),
            "app.t2e.desktop",
            false,
        ),
        (
            format!("{release} --collect-notifications"),
            "app.t2e.desktop",
            true,
        ),
        (
            format!("{release} --collect-notifications"),
            "app.t2e.desktop.dev",
            false,
        ),
        (dev.clone(), "app.t2e.desktop.dev", false),
        (
            format!("{dev} --t2e-project-job /profile job"),
            "app.t2e.desktop.dev",
            false,
        ),
        (
            format!("/usr/bin/grep {release} --collect-notifications"),
            "app.t2e.desktop",
            false,
        ),
        (
            "/usr/bin/other --collect-notifications".into(),
            "app.t2e.desktop",
            false,
        ),
    ] {
        assert_eq!(collects_for(bundle, &args), chosen, "{bundle}: {args}");
    }
}

#[test]
fn a_family_includes_children_of_children_and_nothing_else() {
    let all = parse(
        "  10     1    10 /App/t2e --collect-notifications\n  11    10    11 node cli  --print\n  12    11    11 worker\n  13     1    13 unrelated\nnoise\n",
    );
    assert_eq!(all.len(), 4);
    assert_eq!(all[1].args, "node cli  --print");
    let mut family: Vec<_> = descendants(&all, 10).iter().map(|p| p.id).collect();
    family.sort_unstable();
    assert_eq!(family, [11, 12]);
}

#[test]
fn only_scratch_folders_are_cleared() {
    let root = tempfile::tempdir().unwrap();
    let scratch = tempfile::tempdir_in(root.path()).unwrap().keep();
    fs::write(scratch.join("response"), "draft").unwrap();
    let kept = ["backups", ".tmp", ".tmp-archive"];
    for name in kept {
        fs::create_dir(root.path().join(name)).unwrap();
    }
    let staged = tempfile::NamedTempFile::new_in(root.path()).unwrap();
    clear_scratch_left_in(root.path()).unwrap();
    assert!(!scratch.exists());
    assert!(staged.path().exists());
    for name in kept {
        assert!(root.path().join(name).is_dir(), "{name}");
    }
}
