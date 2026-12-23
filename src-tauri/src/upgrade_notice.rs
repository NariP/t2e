//! The small window shown while an existing workspace is upgraded before the main window exists.
//!
//! The upgrade blocks the main thread, so the window lives in a helper process of the same binary.
//! This process only tells it which step is running; the upgrade itself never depends on it.

use crate::{
    profile::ProfileRoot,
    workspace::migrations::progress::{self, Event, Stage, Watching},
};
use serde_json::{json, Value};
use std::{
    io::Write,
    path::Path,
    process::{Child, Command, Stdio},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

pub const FLAG: &str = "--t2e-upgrade-notice";
pub const PAGE: &str = "upgrade-notice.html";
pub const SIZE: (f64, f64) = (420.0, 232.0);
const DELAY: Duration = Duration::from_secs(1);
const RENDER: &str = include_str!("upgrade_notice.js");

type Sink = Box<dyn Write + Send>;
type Open = Box<dyn Fn() -> Option<Sink> + Send>;
type Pause = Box<dyn FnOnce() + Send>;

#[derive(Default)]
struct State {
    steps: Vec<Stage>,
    current: Option<usize>,
    started: bool,
    finished: bool,
    sink: Option<Sink>,
}

impl State {
    fn line(&self) -> String {
        let steps: Vec<_> = self.steps.iter().map(|stage| stage.name()).collect();
        json!({ "steps": steps, "current": self.current }).to_string()
    }

    fn send(&mut self) {
        let line = self.line();
        let delivered = self
            .sink
            .as_mut()
            .is_some_and(|sink| writeln!(sink, "{line}").and_then(|()| sink.flush()).is_ok());
        if !delivered {
            self.sink = None;
        }
    }

    fn take(&mut self, event: Event) -> bool {
        let before = (self.steps.clone(), self.current);
        match event {
            Event::Waiting => (),
            Event::Plan(steps) => {
                self.steps = steps;
                self.current = None;
            }
            Event::Begin(stage) => {
                self.current = self.steps.iter().position(|step| *step == stage);
            }
        }
        before != (self.steps.clone(), self.current)
    }
}

/// Shows the notice while it is alive. Dropping it closes the window.
pub struct Notice {
    state: Arc<Mutex<State>>,
    _watching: Watching,
}

impl Drop for Notice {
    fn drop(&mut self) {
        if let Ok(mut state) = self.state.lock() {
            state.finished = true;
            state.sink = None;
        }
    }
}

fn watch_with(pause: Pause, open: Open) -> Notice {
    let state = Arc::new(Mutex::new(State::default()));
    let shared = state.clone();
    let opening = Arc::new(Mutex::new(Some((pause, open))));
    let watching = progress::watch(move |event| {
        let Ok(mut state) = shared.lock() else {
            return;
        };
        let changed = state.take(event);
        if state.started {
            if changed {
                state.send();
            }
            return;
        }
        state.started = true;
        let (shared, opening) = (shared.clone(), opening.clone());
        std::thread::spawn(move || {
            let Some((pause, open)) = opening.lock().ok().and_then(|mut parts| parts.take()) else {
                return;
            };
            pause();
            let Ok(mut state) = shared.lock() else {
                return;
            };
            // An upgrade that ends within the delay never shows a window.
            if state.finished {
                return;
            }
            state.sink = open();
            state.send();
        });
    });
    Notice {
        state,
        _watching: watching,
    }
}

struct Helper(Option<Child>);

impl Write for Helper {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        match self.0.as_mut().and_then(|child| child.stdin.as_mut()) {
            Some(pipe) => pipe.write(bytes),
            None => Err(std::io::ErrorKind::BrokenPipe.into()),
        }
    }

    fn flush(&mut self) -> std::io::Result<()> {
        match self.0.as_mut().and_then(|child| child.stdin.as_mut()) {
            Some(pipe) => pipe.flush(),
            None => Ok(()),
        }
    }
}

impl Drop for Helper {
    fn drop(&mut self) {
        let Some(mut child) = self.0.take() else {
            return;
        };
        // The helper leaves when its input closes; it is only killed if it does not.
        drop(child.stdin.take());
        let limit = Instant::now() + Duration::from_secs(2);
        while Instant::now() < limit {
            if !matches!(child.try_wait(), Ok(None)) {
                return;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        let _ = child.kill();
        let _ = child.wait();
    }
}

pub fn language(root: &Path) -> &'static str {
    match ProfileRoot(root.to_owned()).read("onboarding") {
        Ok(Some(settings)) if settings["language"] == "ko" => "ko",
        _ => "en",
    }
}

pub fn theme(root: &Path) -> &'static str {
    match ProfileRoot(root.to_owned()).read("preferences") {
        Ok(Some(settings)) if settings["theme"] == "dark" => "dark",
        Ok(Some(settings)) if settings["theme"] == "light" => "light",
        _ => "system",
    }
}

fn helper(
    program: Option<std::path::PathBuf>,
    language: &'static str,
    theme: &'static str,
) -> Open {
    Box::new(move || {
        let child = Command::new(program.as_ref()?)
            .args([FLAG, language, theme])
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .ok()?;
        Some(Box::new(Helper(Some(child))) as Sink)
    })
}

/// Watches upgrades started on this thread for the profile at `root`.
pub fn watch(root: &Path) -> Notice {
    let program = std::env::current_exe().ok();
    watch_with(
        Box::new(|| std::thread::sleep(DELAY)),
        helper(program, language(root), theme(root)),
    )
}

/// The language and theme this process was asked to show the notice in, when it is the helper.
pub fn requested() -> Option<(String, String)> {
    let mut args = std::env::args().skip(1);
    if args.next().as_deref() != Some(FLAG) {
        return None;
    }
    let language = args.next().filter(|value| value == "ko");
    let theme = args
        .next()
        .filter(|value| matches!(value.as_str(), "light" | "dark"));
    Some((
        language.unwrap_or_else(|| "en".into()),
        theme.unwrap_or_else(|| "system".into()),
    ))
}

/// The script that draws one progress line from the main process in the notice page.
pub fn script(language: &str, theme: &str, line: &str) -> String {
    let mut model = serde_json::from_str::<Value>(line)
        .ok()
        .filter(Value::is_object)
        .unwrap_or_else(|| json!({ "steps": [], "current": null }));
    model["language"] = json!(language);
    model["theme"] = json!(theme);
    format!("{}({model});", RENDER.trim_end().trim_end_matches(';'))
}

#[cfg(test)]
#[path = "upgrade_notice_tests.rs"]
mod tests;
