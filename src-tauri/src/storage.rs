pub mod creative;
mod disk;
mod macos_update;
pub(crate) mod media;
pub mod media_host;
#[cfg(test)]
mod media_tests;
#[cfg(test)]
mod output_tests;
pub(crate) mod outputs;
mod power;
pub mod project_host;
pub mod release;
pub mod renderer_files;
pub mod runner_files;
mod tauri_update;
pub use macos_update::{verify_digest, verify_manifest};
#[cfg(test)]
mod tests;

use crate::profile::ProfileRoot;
use chrono::{Local, Timelike};
use disk::{Plan, Report, Result};
use macos_update::MacDistribution;
use power::{Mode, SleepSettings};
use serde::Serialize;
use std::{
    process::{Child, Command, Stdio},
    sync::{Mutex, MutexGuard, OnceLock},
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager, State};
use tauri_update::UpdateChannel;

#[derive(Default)]
pub struct Maintenance {
    output: Mutex<Option<project_host::Confirmed>>,
    media: Mutex<media_host::MediaState>,
    disk: Mutex<DiskState>,
    power: Mutex<PowerState>,
    distribution: Mutex<DistributionState>,
}

#[derive(Default)]
struct DiskState {
    counter: u64,
    plan: Option<(u64, Plan)>,
}

#[derive(Default)]
struct DistributionState {
    installing: bool,
    launched: Option<MacDistribution>,
}

#[derive(Default)]
struct PowerState {
    settings: SleepSettings,
    jobs: usize,
    manual: Option<(Mode, Option<Instant>)>,
    assertion: Option<(Mode, Child)>,
    error: Option<String>,
}
impl Drop for PowerState {
    fn drop(&mut self) {
        self.stop_assertion();
    }
}
impl PowerState {
    fn stop_assertion(&mut self) {
        if let Some((_, mut child)) = self.assertion.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
    fn desired(&mut self, minute: u16, now: Instant) -> Mode {
        if self
            .manual
            .is_some_and(|(_, until)| until.is_some_and(|deadline| deadline <= now))
        {
            self.manual = None;
        }
        self.manual
            .map(|(mode, _)| mode)
            .unwrap_or_else(|| self.settings.mode(minute, self.jobs))
    }
    fn update(&mut self, isolated: bool) -> Result<()> {
        let now = Local::now();
        self.apply_at(
            (now.hour() * 60 + now.minute()) as u16,
            Instant::now(),
            isolated,
        )
    }
    fn apply_at(&mut self, minute: u16, now: Instant, isolated: bool) -> Result<()> {
        let mode = self.desired(minute, now);
        if isolated {
            self.stop_assertion();
            return Ok(());
        }
        if let Some((active, child)) = &mut self.assertion {
            if *active == mode && child.try_wait().map_err(|e| e.to_string())?.is_none() {
                return Ok(());
            }
        }
        self.stop_assertion();
        if mode != Mode::Off {
            let flag = match mode {
                Mode::Display => "-di",
                Mode::Mac => "-i",
                Mode::Off => unreachable!(),
            };
            let child = Command::new("/usr/bin/caffeinate")
                .args([flag, "-w", &std::process::id().to_string()])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .map_err(|e| e.to_string())?;
            self.assertion = Some((mode, child));
        }
        Ok(())
    }
}
fn isolated() -> bool {
    cfg!(test) || std::env::var_os("T2E_PROFILE_ROOT").is_some()
}
fn lock<T>(mutex: &Mutex<T>) -> Result<MutexGuard<'_, T>> {
    mutex
        .lock()
        .map_err(|_| "Maintenance state unavailable".into())
}
impl Maintenance {
    pub fn restore_power(&self, root: &std::path::Path) {
        if let Ok(mut power) = self.power.lock() {
            match disk::load_or_default(root, "sleep-settings.json") {
                Ok(config) => power.settings = config,
                Err(e) => power.error = Some(e),
            }
        }
    }
}
pub fn start_power_schedule(app: &AppHandle) {
    let app = app.clone();
    let state = app.state::<Maintenance>();
    let root = app.state::<ProfileRoot>();
    state.restore_power(&root.0);
    if isolated() {
        return;
    }
    std::thread::spawn(move || loop {
        let state = app.state::<Maintenance>();
        let root = app.state::<ProfileRoot>();
        if let Ok(mut power) = state.power.lock() {
            if let Ok(config) = disk::load_or_default(&root.0, "sleep-settings.json") {
                power.settings = config;
            }
            if let Err(e) = power.update(false) {
                power.error = Some(e);
            }
        }
        let secs = 60 - Local::now().second();
        std::thread::sleep(Duration::from_secs(u64::from(secs)));
    });
}

pub struct LocalWork(AppHandle);
pub fn local_work(app: &AppHandle) -> LocalWork {
    let state = app.state::<Maintenance>();
    if let Ok(mut power) = state.power.lock() {
        power.jobs += 1;
        if let Err(e) = power.update(isolated()) {
            power.error = Some(e);
        }
    }
    LocalWork(app.clone())
}
impl Drop for LocalWork {
    fn drop(&mut self) {
        let state = self.0.state::<Maintenance>();
        if let Ok(mut power) = state.power.lock() {
            power.jobs = power.jobs.saturating_sub(1);
            if let Err(e) = power.update(isolated()) {
                power.error = Some(e);
            }
        };
    }
}

pub(crate) fn report(root: &std::path::Path) -> Result<Report> {
    let mut report = disk::inventory(root)?;
    if root.join("workspace.sqlite3").is_file() {
        let (sessions, attachments) = media::usage(&media_host::db(root)?)?;
        for (category, amount) in [("sessions", sessions), ("attachments", attachments)] {
            let bytes = report.totals.entry(category.into()).or_default();
            *bytes = bytes.saturating_add(amount);
        }
    }
    Ok(report)
}
const REVIEW_SECONDS: i64 = 15 * 60;
fn reviews(db: &rusqlite::Connection) -> Result<()> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS storage_reviews(ticket TEXT PRIMARY KEY,thread TEXT NOT NULL,selected TEXT NOT NULL,items TEXT NOT NULL,expires INTEGER NOT NULL);DELETE FROM storage_reviews WHERE expires<unixepoch()")
        .map_err(|e| e.to_string())
}
pub(crate) fn review(
    db: &rusqlite::Connection,
    root: &std::path::Path,
    thread: &str,
    selected: &[String],
) -> Result<serde_json::Value> {
    let plan = disk::preview(root, selected)?;
    reviews(db)?;
    let ticket = uuid::Uuid::new_v4().to_string();
    let items = serde_json::to_value(&plan.items).map_err(|e| e.to_string())?;
    db.execute(
        "INSERT INTO storage_reviews VALUES(?,?,?,?,unixepoch()+?)",
        rusqlite::params![
            ticket,
            thread,
            serde_json::to_string(selected).map_err(|e| e.to_string())?,
            items.to_string(),
            REVIEW_SECONDS
        ],
    )
    .map_err(|e| e.to_string())?;
    Ok(serde_json::json!({"ticket": ticket, "items": items}))
}
fn reviewed(
    db: &rusqlite::Connection,
    ticket: &str,
) -> Result<(Vec<String>, serde_json::Value, i64)> {
    reviews(db)?;
    let (selected, items, expires): (String, String, i64) = db
        .query_row(
            "SELECT selected,items,expires FROM storage_reviews WHERE ticket=? AND expires>=unixepoch()",
            [ticket],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .map_err(|_| "This cleanup review is no longer available. Review it again.")?;
    Ok((
        serde_json::from_str(&selected).map_err(|e| e.to_string())?,
        serde_json::from_str(&items).map_err(|e| e.to_string())?,
        expires,
    ))
}
pub fn review_items(root: &std::path::Path, ticket: &str) -> Result<serde_json::Value> {
    let db = crate::workspace::model::database(root)?;
    let (_, items, expires) = reviewed(&db, ticket)?;
    Ok(serde_json::json!({"items": items, "expires": expires}))
}
pub fn clean_reviewed(root: &std::path::Path, ticket: &str) -> Result<()> {
    let db = crate::workspace::model::database(root)?;
    let (selected, items, _) = reviewed(&db, ticket)?;
    if db
        .execute("DELETE FROM storage_reviews WHERE ticket=?", [ticket])
        .map_err(|e| e.to_string())?
        != 1
    {
        return Err("This cleanup review is no longer available. Review it again.".into());
    }
    let plan = disk::preview(root, &selected)?;
    if serde_json::to_value(&plan.items).map_err(|e| e.to_string())? != items {
        return Err("Storage changed. Review the selection again.".into());
    }
    disk::clean(root, &plan)
}
#[tauri::command]
pub fn storage_report(root: State<ProfileRoot>, state: State<Maintenance>) -> Result<Report> {
    let _guard = lock(&state.disk)?;
    report(&root.0)
}
#[tauri::command]
pub fn storage_review(root: State<ProfileRoot>, ticket: String) -> Result<serde_json::Value> {
    review_items(&root.0, &ticket)
}
#[tauri::command]
pub fn storage_clean_reviewed(
    root: State<ProfileRoot>,
    state: State<Maintenance>,
    ticket: String,
) -> Result<()> {
    let _guard = lock(&state.disk)?;
    clean_reviewed(&root.0, &ticket)
}
#[derive(Serialize)]
pub struct Review {
    ticket: u64,
    items: Vec<disk::Item>,
}
#[tauri::command]
pub fn storage_preview(
    root: State<ProfileRoot>,
    state: State<Maintenance>,
    selected: Vec<String>,
) -> Result<Review> {
    let mut disk = lock(&state.disk)?;
    let plan = disk::preview(&root.0, &selected)?;
    disk.counter = disk
        .counter
        .checked_add(1)
        .ok_or("Cleanup request limit reached")?;
    let ticket = disk.counter;
    let items = plan.items.clone();
    disk.plan = Some((ticket, plan));
    Ok(Review { ticket, items })
}
#[tauri::command]
pub fn storage_clean(
    root: State<ProfileRoot>,
    state: State<Maintenance>,
    ticket: u64,
) -> Result<()> {
    let mut disk = lock(&state.disk)?;
    if Some(ticket) != disk.plan.as_ref().map(|(id, _)| *id) {
        return Err("Review this selection again".into());
    }
    let (_, plan) = disk.plan.take().ok_or("Missing selection")?;
    disk::clean(&root.0, &plan)
}
#[tauri::command]
pub fn storage_notice(root: State<ProfileRoot>, state: State<Maintenance>) -> Result<Option<u64>> {
    let _guard = lock(&state.disk)?;
    disk::notice(&root.0)
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PowerView {
    settings: SleepSettings,
    manual: Mode,
    active: Mode,
    local_jobs: usize,
    error: Option<String>,
}
fn view(state: &PowerState) -> PowerView {
    PowerView {
        settings: state.settings.clone(),
        manual: state.manual.map_or(Mode::Off, |(m, _)| m),
        active: state.assertion.as_ref().map_or(Mode::Off, |(m, _)| *m),
        local_jobs: state.jobs,
        error: state.error.clone(),
    }
}
#[tauri::command]
pub fn sleep_settings(root: State<ProfileRoot>, state: State<Maintenance>) -> Result<PowerView> {
    let mut power = lock(&state.power)?;
    power.settings = disk::load_or_default(&root.0, "sleep-settings.json")?;
    Ok(view(&power))
}
pub(crate) fn sleep_preference(
    root: &std::path::Path,
    change: Option<(bool, Option<(u16, u16)>)>,
) -> Result<(bool, Option<(u16, u16)>)> {
    let mut settings: SleepSettings = disk::load_or_default(root, "sleep-settings.json")?;
    if let Some((during_work, window)) = change {
        settings = SleepSettings {
            during_work,
            window: window.map(|(start, end)| power::Window { start, end }),
        };
        if !settings.window.as_ref().is_none_or(|w| w.valid()) {
            return Err("Choose different start and end times".into());
        }
        disk::save(root, "sleep-settings.json", &settings)?;
    }
    Ok((
        settings.during_work,
        settings.window.map(|w| (w.start, w.end)),
    ))
}
#[tauri::command]
pub fn sleep_save(
    root: State<ProfileRoot>,
    state: State<Maintenance>,
    settings: SleepSettings,
) -> Result<PowerView> {
    if !settings.window.as_ref().is_none_or(|w| w.valid()) {
        return Err("Choose different start and end times".into());
    }
    let mut power = lock(&state.power)?;
    disk::save(&root.0, "sleep-settings.json", &settings)?;
    power.settings = settings;
    power.update(isolated())?;
    power.error = None;
    Ok(view(&power))
}
#[tauri::command]
pub fn sleep_manual(state: State<Maintenance>, mode: Mode, hour: bool) -> Result<PowerView> {
    let mut power = lock(&state.power)?;
    power.manual = (mode != Mode::Off).then_some((
        mode,
        hour.then(|| Instant::now() + Duration::from_secs(3600)),
    ));
    power.update(isolated())?;
    power.error = None;
    Ok(view(&power))
}
static UPDATER: OnceLock<AppHandle> = OnceLock::new();

pub fn attach_updater(app: AppHandle) {
    let _ = UPDATER.set(app);
}

fn updates_disabled() -> bool {
    isolated() || crate::dev::isolated()
}

struct InstallPermit<'a>(&'a Mutex<DistributionState>);

impl<'a> InstallPermit<'a> {
    fn acquire(distribution: &'a Mutex<DistributionState>) -> Result<Self> {
        let mut state = lock(distribution)?;
        if state.installing || state.launched.is_some() {
            return Err("The installer is already open".into());
        }
        state.installing = true;
        Ok(Self(distribution))
    }
}

impl Drop for InstallPermit<'_> {
    fn drop(&mut self) {
        if let Ok(mut state) = self.0.lock() {
            state.installing = false;
        }
    }
}

fn package_feed() -> Result<MacDistribution> {
    MacDistribution::configured()?.ok_or_else(|| "No release channel configured".into())
}

#[tauri::command]
pub async fn release_status(app: AppHandle) -> Result<Option<String>> {
    if updates_disabled() {
        return Ok(None);
    }
    match tauri_update::configured()? {
        None => Ok(None),
        Some(UpdateChannel::MacDistribution) => tauri::async_runtime::spawn_blocking(|| {
            release::available(&mut package_feed()?, env!("CARGO_PKG_VERSION"))
        })
        .await
        .map_err(|e| e.to_string())?,
        Some(UpdateChannel::TauriUpdater(cfg)) => tauri_update::check(&app, &cfg).await,
    }
}

#[tauri::command]
pub async fn release_install(
    app: AppHandle,
    state: State<'_, Maintenance>,
    version: String,
) -> Result<()> {
    if updates_disabled() {
        return Err("Updates are disabled for isolated profiles".into());
    }
    let _permit = InstallPermit::acquire(&state.distribution)?;
    match tauri_update::configured()?.ok_or("No release channel configured")? {
        UpdateChannel::MacDistribution => {
            let feed = tauri::async_runtime::spawn_blocking(move || -> Result<MacDistribution> {
                let mut feed = package_feed()?;
                release::install(&mut feed, env!("CARGO_PKG_VERSION"), &version)?;
                Ok(feed)
            })
            .await
            .map_err(|e| e.to_string())??;
            lock(&state.distribution)?.launched = Some(feed);
            Ok(())
        }
        UpdateChannel::TauriUpdater(cfg) => tauri_update::install(&app, &cfg, &version).await,
    }
}

pub(crate) fn release_status_for_tool() -> Result<Option<String>> {
    if updates_disabled() {
        return Ok(None);
    }
    let app = UPDATER.get().ok_or("Updater unavailable")?;
    tauri::async_runtime::block_on(release_status(app.clone()))
}

pub(crate) fn install_release(version: &str) -> Result<()> {
    if updates_disabled() {
        return Err("Updates are disabled for isolated profiles".into());
    }
    let app = UPDATER.get().ok_or("Updater unavailable")?;
    tauri::async_runtime::block_on(release_install(
        app.clone(),
        app.state::<Maintenance>(),
        version.to_owned(),
    ))
}
#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SystemStatus {
    memory_bytes: Option<u64>,
    memory_used: Option<u64>,
    disk_available: Option<u64>,
    disk_total: Option<u64>,
    battery_percent: Option<u8>,
}
fn output(program: &str, args: &[&str]) -> Option<String> {
    let out = Command::new(program)
        .args(args)
        .env("LC_ALL", "C")
        .stdin(Stdio::null())
        .output()
        .ok()?;
    out.status
        .success()
        .then(|| String::from_utf8_lossy(&out.stdout).into_owned())
}
#[tauri::command(async)]
pub fn system_status(root: State<ProfileRoot>) -> Result<SystemStatus> {
    system(&root.0)
}
pub fn system(root: &std::path::Path) -> Result<SystemStatus> {
    if isolated() {
        return Ok(SystemStatus::default());
    }
    read_system(root)
}
fn occupied_memory(text: &str) -> Option<u64> {
    let page_size = text
        .lines()
        .next()?
        .split("page size of ")
        .nth(1)?
        .split_whitespace()
        .next()?
        .parse::<u64>()
        .ok()?;
    let count = |key: &str| {
        text.lines().find_map(|line| {
            line.trim()
                .strip_prefix(key)
                .and_then(|s| s.trim().trim_end_matches('.').parse::<u64>().ok())
        })
    };
    let resident = count("Pages active:")?
        .checked_add(count("Pages wired down:")?)?
        .checked_add(count("Pages occupied by compressor:")?)?;
    resident.checked_mul(page_size)
}
fn battery_level(text: &str) -> Option<u8> {
    let (before, _) = text.split_once('%')?;
    before
        .split_whitespace()
        .next_back()?
        .parse::<u8>()
        .ok()
        .filter(|n| *n <= 100)
}
pub fn read_system(root: &std::path::Path) -> Result<SystemStatus> {
    let disk = rustix::fs::statvfs(root).map_err(|e| e.to_string())?;
    let battery_percent = output("/usr/bin/pmset", &["-g", "batt"]).and_then(|s| battery_level(&s));
    let memory_used = output("/usr/bin/vm_stat", &[]).and_then(|s| occupied_memory(&s));
    #[cfg(target_os = "macos")]
    let memory_bytes =
        Some(objc2_foundation::NSProcessInfo::processInfo().physicalMemory()).filter(|n| *n > 0);
    #[cfg(not(target_os = "macos"))]
    let memory_bytes = None;
    Ok(SystemStatus {
        memory_bytes,
        memory_used,
        battery_percent,
        disk_available: Some(disk.f_bavail.saturating_mul(disk.f_frsize)),
        disk_total: Some(disk.f_blocks.saturating_mul(disk.f_frsize)),
    })
}

#[cfg(test)]
mod diagnostics_tests {
    use super::*;
    #[test]
    fn reads_memory_bytes_using_reported_host_page_size_and_localized_battery_output() {
        let example = "Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages free: 2.\nPages active: 3.\nPages wired down: 4.\nPages occupied by compressor: 5.\n";
        assert_eq!(occupied_memory(example), Some(196608));
        assert_eq!(occupied_memory("incomplete"), None);
        assert_eq!(
            battery_level("Now drawing from 'AC Power'\n -InternalBattery-0 (id=12) 91%; charging"),
            Some(91)
        );
        assert_eq!(battery_level("Now drawing from 'AC Power'"), None);
    }
    #[test]
    #[ignore = "Requires access to local macOS hardware metrics"]
    fn reads_macos_status_without_contacting_a_service() {
        let root = tempfile::tempdir().unwrap();
        let status = read_system(root.path()).unwrap();
        assert!(status.disk_total.is_some_and(|n| n > 0));
        assert!(status.disk_available <= status.disk_total);
        assert!(status.memory_bytes.is_some_and(|n| n > 0));
        assert!(status.memory_used.is_some_and(|n| n > 0));
        assert!(status.battery_percent.is_none_or(|n| n <= 100));
    }
}

#[cfg(test)]
mod power_host_tests {
    use super::*;
    #[test]
    fn manual_display_expires_back_to_active_work_without_turning_off_mac() {
        let now = Instant::now();
        let deadline = now + Duration::from_secs(3600);
        let mut p = PowerState {
            jobs: 2,
            manual: Some((Mode::Display, Some(deadline))),
            settings: SleepSettings::default(),
            assertion: None,
            error: None,
        };
        assert_eq!(p.desired(10, now), Mode::Display);
        assert_eq!(p.desired(10, deadline), Mode::Mac);
        p.jobs -= 1;
        assert_eq!(p.desired(10, deadline), Mode::Mac);
        p.jobs -= 1;
        assert_eq!(p.desired(10, deadline), Mode::Off);
    }
    #[test]
    fn independently_enabled_schedule_survives_last_local_cancellation() {
        let mut p = PowerState {
            jobs: 1,
            settings: SleepSettings {
                during_work: true,
                window: Some(power::Window {
                    start: 1380,
                    end: 420,
                }),
            },
            manual: None,
            assertion: None,
            error: None,
        };
        assert_eq!(p.desired(1380, Instant::now()), Mode::Mac);
        p.jobs -= 1;
        assert_eq!(p.desired(0, Instant::now()), Mode::Mac);
        assert_eq!(p.desired(420, Instant::now()), Mode::Off);
    }
}
#[cfg(all(test, target_os = "macos"))]
mod assertion_acceptance {
    use super::*;
    use std::{thread::sleep, time::Duration};
    fn inspect(pid: u32) -> (bool, bool) {
        let status = Command::new("/usr/bin/pmset")
            .args(["-g", "assertions"])
            .output()
            .unwrap();
        assert!(status.status.success());
        let lines = String::from_utf8_lossy(&status.stdout);
        let owned = lines
            .lines()
            .filter(|v| v.contains(&format!("pid {pid}(")))
            .collect::<Vec<_>>();
        (
            owned
                .iter()
                .any(|s| s.contains("PreventUserIdleSystemSleep")),
            owned
                .iter()
                .any(|s| s.contains("PreventUserIdleDisplaySleep")),
        )
    }
    fn observe(pid: u32, expected: (bool, bool)) {
        for _ in 0..30 {
            if inspect(pid) == expected {
                return;
            }
            sleep(Duration::from_millis(50));
        }
        assert_eq!(inspect(pid), expected);
    }
    #[test]
    #[ignore = "opt-in macOS acceptance uses a temporary real idle-sleep assertion"]
    fn local_jobs_and_midnight_window_have_one_real_system_assertion_and_no_display_assertion() {
        let mut state = PowerState::default();
        state.apply_at(600, Instant::now(), false).unwrap();
        assert!(state.assertion.is_none());
        state.jobs = 1;
        state.apply_at(600, Instant::now(), false).unwrap();
        let job = state.assertion.as_ref().unwrap().1.id();
        observe(job, (true, false));
        state.jobs = 2;
        state.apply_at(600, Instant::now(), false).unwrap();
        state.jobs = 1;
        state.apply_at(600, Instant::now(), false).unwrap();
        assert_eq!(state.assertion.as_ref().unwrap().1.id(), job);
        state.jobs = 0;
        state.apply_at(600, Instant::now(), false).unwrap();
        assert!(state.assertion.is_none());
        observe(job, (false, false));
        state.settings = SleepSettings {
            during_work: false,
            window: Some(power::Window {
                start: 1380,
                end: 420,
            }),
        };
        state.apply_at(1379, Instant::now(), false).unwrap();
        assert!(state.assertion.is_none());
        state.apply_at(1380, Instant::now(), false).unwrap();
        let window = state.assertion.as_ref().unwrap().1.id();
        observe(window, (true, false));
        for minute in [0, 419] {
            state.apply_at(minute, Instant::now(), false).unwrap();
            assert_eq!(state.assertion.as_ref().unwrap().1.id(), window);
        }
        state.apply_at(420, Instant::now(), false).unwrap();
        observe(window, (false, false));
        state.settings.during_work = true;
        state.jobs = 1;
        state.apply_at(419, Instant::now(), false).unwrap();
        let extended = state.assertion.as_ref().unwrap().1.id();
        state.apply_at(420, Instant::now(), false).unwrap();
        assert_eq!(state.assertion.as_ref().unwrap().1.id(), extended);
        observe(extended, (true, false));
        state.jobs = 0;
        state.apply_at(421, Instant::now(), false).unwrap();
        observe(extended, (false, false));
        let now = Instant::now();
        state.manual = Some((Mode::Display, Some(now + Duration::from_secs(3600))));
        state.apply_at(600, now, false).unwrap();
        let display = state.assertion.as_ref().unwrap().1.id();
        observe(display, (true, true));
        state
            .apply_at(659, now + Duration::from_secs(3599), false)
            .unwrap();
        assert_eq!(state.assertion.as_ref().unwrap().1.id(), display);
        state
            .apply_at(660, now + Duration::from_secs(3600), false)
            .unwrap();
        observe(display, (false, false));
    }
}
