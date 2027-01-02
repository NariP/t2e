use super::{error, Result};
use rustix::process::{kill_process, kill_process_group, Pid, Signal};
use std::{fs, path::Path, process::Command, thread::sleep, time::Duration};

const CHECKS_BEFORE_KILLING: u32 = 60;
const CHECK_AGAIN: Duration = Duration::from_millis(50);

#[derive(Clone, Debug, PartialEq, Eq)]
struct Process {
    id: i32,
    parent: i32,
    group: i32,
    args: String,
}

fn parse(listing: &str) -> Vec<Process> {
    listing
        .lines()
        .filter_map(|line| {
            let (id, rest) = line.trim_start().split_once(' ')?;
            let (parent, rest) = rest.trim_start().split_once(' ')?;
            let (group, args) = rest.trim_start().split_once(' ')?;
            Some(Process {
                id: id.parse().ok()?,
                parent: parent.parse().ok()?,
                group: group.parse().ok()?,
                args: args.trim().to_owned(),
            })
        })
        .collect()
}

fn mine() -> Result<Vec<Process>> {
    let user = rustix::process::getuid().as_raw().to_string();
    let listing = Command::new("/bin/ps")
        .args(["-ww", "-U", &user, "-o", "pid=,ppid=,pgid=,args="])
        .output()
        .map_err(error)?;
    Ok(parse(&String::from_utf8_lossy(&listing.stdout)))
}

fn descendants(all: &[Process], ancestor: i32) -> Vec<Process> {
    let mut found: Vec<Process> = Vec::new();
    let mut parents = vec![ancestor];
    while let Some(parent) = parents.pop() {
        for child in all.iter().filter(|process| process.parent == parent) {
            if child.id != ancestor && !found.contains(child) {
                parents.push(child.id);
                found.push(child.clone());
            }
        }
    }
    found
}

fn signal(process: &Process, signal: Signal) {
    let Some(id) = Pid::from_raw(process.id).filter(|_| process.id > 1) else {
        return;
    };
    let _ = if process.group == process.id {
        kill_process_group(id, signal)
    } else {
        kill_process(id, signal)
    };
}

fn still_running(family: &[Process]) -> Result<Vec<Process>> {
    let now = mine()?;
    Ok(family
        .iter()
        .filter(|old| {
            now.iter()
                .any(|process| process.id == old.id && process.args == old.args)
        })
        .cloned()
        .collect())
}

fn stop_matching(is_collector: impl Fn(&str) -> bool) -> Result<()> {
    let mut family = Vec::new();
    for collector in mine()?
        .into_iter()
        .filter(|process| is_collector(&process.args))
    {
        signal(&collector, Signal::STOP);
        family.extend(descendants(&mine()?, collector.id));
        family.push(collector);
    }
    for process in &family {
        signal(process, Signal::TERM);
        signal(process, Signal::CONT);
    }
    for _ in 0..CHECKS_BEFORE_KILLING {
        family = still_running(&family)?;
        if family.is_empty() {
            return Ok(());
        }
        sleep(CHECK_AGAIN);
    }
    for process in still_running(&family)? {
        signal(&process, Signal::KILL);
    }
    Ok(())
}

fn collects_for(bundle: &str, args: &str) -> bool {
    args.strip_suffix(&format!(" {}", super::FLAG))
        .map(Path::new)
        .is_some_and(|program| {
            program.is_absolute()
                && program.is_file()
                && program.file_name().is_some_and(|name| name == "t2e")
                && crate::dev::bundle_identifier_for(program) == bundle
        })
}

pub(crate) fn stop_running(root: &Path) -> Result<()> {
    let bundle = crate::dev::bundle_identifier();
    let collected = super::collected_profile(bundle)?;
    if super::isolated() || collected.canonicalize().ok().as_deref() != Some(root) {
        return Ok(());
    }
    stop_matching(|args| collects_for(bundle, args))
}

pub(crate) fn clear_scratch_left_in(root: &Path) -> Result<()> {
    for entry in fs::read_dir(root).map_err(error)? {
        let entry = entry.map_err(error)?;
        let is_scratch = entry.file_type().is_ok_and(|kind| kind.is_dir())
            && entry
                .file_name()
                .to_str()
                .is_some_and(|name| name.len() == 10 && name.starts_with(".tmp"));
        if is_scratch {
            fs::remove_dir_all(entry.path()).map_err(error)?;
        }
    }
    Ok(())
}

#[cfg(test)]
#[path = "stop_tests.rs"]
pub(crate) mod tests;
