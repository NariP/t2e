use super::*;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

#[derive(Clone, Default)]
struct Window {
    opened: Arc<AtomicUsize>,
    closed: Arc<AtomicBool>,
    text: Arc<Mutex<Vec<u8>>>,
}

struct Pipe(Window);

impl Write for Pipe {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        self.0.text.lock().unwrap().extend_from_slice(bytes);
        Ok(bytes.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

impl Drop for Pipe {
    fn drop(&mut self) {
        self.0.closed.store(true, Ordering::SeqCst);
    }
}

impl Window {
    fn opener(&self) -> Open {
        let window = self.clone();
        Box::new(move || {
            window.opened.fetch_add(1, Ordering::SeqCst);
            Some(Box::new(Pipe(window.clone())) as Sink)
        })
    }

    fn lines(&self) -> Vec<String> {
        String::from_utf8(self.text.lock().unwrap().clone())
            .unwrap()
            .lines()
            .map(str::to_owned)
            .collect()
    }

    fn opened(&self) -> usize {
        self.opened.load(Ordering::SeqCst)
    }
}

const SOON: Duration = Duration::from_millis(40);

fn settle() {
    std::thread::sleep(SOON * 4);
}

fn all() -> Event {
    Event::Plan(vec![Stage::Backup, Stage::Workspace, Stage::Attachments])
}

#[test]
fn no_window_opens_when_nothing_is_upgraded() {
    let window = Window::default();
    let notice = watch_with(SOON, window.opener());
    settle();
    drop(notice);
    assert_eq!(window.opened(), 0);
}

#[test]
fn no_window_opens_when_the_upgrade_ends_within_the_delay() {
    let window = Window::default();
    let notice = watch_with(SOON, window.opener());
    progress::report(all());
    progress::report(Event::Begin(Stage::Backup));
    drop(notice);
    settle();
    assert_eq!(window.opened(), 0);
}

#[test]
fn a_slow_upgrade_opens_one_window_follows_each_step_and_closes_it() {
    let window = Window::default();
    let notice = watch_with(SOON, window.opener());
    progress::report(all());
    progress::report(Event::Begin(Stage::Backup));
    settle();
    assert_eq!(window.opened(), 1);
    progress::report(Event::Begin(Stage::Workspace));
    progress::report(Event::Begin(Stage::Workspace));
    progress::report(Event::Begin(Stage::Attachments));
    assert_eq!(
        window.lines(),
        [
            r#"{"current":0,"steps":["backup","workspace","attachments"]}"#,
            r#"{"current":1,"steps":["backup","workspace","attachments"]}"#,
            r#"{"current":2,"steps":["backup","workspace","attachments"]}"#,
        ]
    );
    assert!(!window.closed.load(Ordering::SeqCst));
    drop(notice);
    assert!(window.closed.load(Ordering::SeqCst));
    assert_eq!(window.opened(), 1);
}

#[test]
fn waiting_for_another_process_opens_the_window_without_steps() {
    let window = Window::default();
    let notice = watch_with(SOON, window.opener());
    progress::report(Event::Waiting);
    progress::report(Event::Waiting);
    settle();
    assert_eq!(window.lines(), [r#"{"current":null,"steps":[]}"#]);
    progress::report(Event::Plan(vec![Stage::Attachments]));
    progress::report(Event::Begin(Stage::Attachments));
    assert_eq!(
        window.lines()[1..],
        [
            r#"{"current":null,"steps":["attachments"]}"#,
            r#"{"current":0,"steps":["attachments"]}"#,
        ]
    );
    drop(notice);
}

#[test]
fn an_upgrade_is_not_disturbed_when_the_window_cannot_open_or_goes_away() {
    let tried = Arc::new(AtomicUsize::new(0));
    let count = tried.clone();
    let notice = watch_with(
        SOON,
        Box::new(move || {
            count.fetch_add(1, Ordering::SeqCst);
            None
        }),
    );
    progress::report(all());
    settle();
    progress::report(Event::Begin(Stage::Workspace));
    drop(notice);
    assert_eq!(tried.load(Ordering::SeqCst), 1);

    struct Gone;
    impl Write for Gone {
        fn write(&mut self, _: &[u8]) -> std::io::Result<usize> {
            Err(std::io::ErrorKind::BrokenPipe.into())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }
    let notice = watch_with(SOON, Box::new(|| Some(Box::new(Gone) as Sink)));
    progress::report(all());
    settle();
    progress::report(Event::Begin(Stage::Attachments));
    drop(notice);
}

#[test]
fn reports_after_the_notice_is_dropped_are_ignored() {
    let window = Window::default();
    drop(watch_with(SOON, window.opener()));
    progress::report(all());
    settle();
    assert_eq!(window.opened(), 0);
}

#[test]
fn the_language_and_theme_come_from_settings_without_opening_the_workspace() {
    let root = tempfile::tempdir().unwrap();
    assert_eq!(
        (language(root.path()), theme(root.path())),
        ("en", "system")
    );
    let profile = ProfileRoot(root.path().to_owned());
    profile
        .write("onboarding", &json!({ "language": "ko" }))
        .unwrap();
    profile
        .write("preferences", &json!({ "theme": "dark" }))
        .unwrap();
    assert_eq!((language(root.path()), theme(root.path())), ("ko", "dark"));
    profile
        .write("preferences", &json!({ "theme": "sepia" }))
        .unwrap();
    assert_eq!(theme(root.path()), "system");
    assert!(!root.path().join("workspace.sqlite3").exists());
}

#[test]
fn the_page_script_carries_the_step_language_and_theme() {
    let drawn = script(
        "ko",
        "dark",
        r#"{"current":1,"steps":["backup","workspace"]}"#,
    );
    assert!(drawn.starts_with("(function (model) {"));
    assert!(drawn.ends_with(
        r#"({"current":1,"language":"ko","steps":["backup","workspace"],"theme":"dark"});"#
    ));
    let empty = script("en", "system", "not json");
    assert!(empty.ends_with(r#"({"current":null,"language":"en","steps":[],"theme":"system"});"#));
}

#[test]
fn the_page_has_every_step_the_upgrade_can_report() {
    let page = include_str!("../../public/upgrade-notice.html");
    for stage in [Stage::Backup, Stage::Workspace, Stage::Attachments] {
        assert!(page.contains(&format!(r#"data-step="{}""#, stage.name())));
    }
    assert!(page.contains("Updating your workspace"));
    assert!(!page.contains("<script"));
}
