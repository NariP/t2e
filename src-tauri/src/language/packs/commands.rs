use super::*;
use crate::workspace::model::fallback::{LocalRunnerReadiness, RunnerReadiness};
use std::sync::Arc;
use tauri::{AppHandle, Emitter, State};

static APP: std::sync::OnceLock<AppHandle> = std::sync::OnceLock::new();

pub fn attach(app: AppHandle) {
    let _ = APP.set(app);
}

#[cfg(test)]
thread_local! {
    static TEST_JOBS: Arc<Manager> = Arc::default();
    static PENDING: std::cell::RefCell<Option<Work>> = const { std::cell::RefCell::new(None) };
}

pub fn manager() -> Arc<Manager> {
    #[cfg(test)]
    {
        TEST_JOBS.with(Arc::clone)
    }
    #[cfg(not(test))]
    {
        static JOBS: std::sync::LazyLock<Arc<Manager>> = std::sync::LazyLock::new(Arc::default);
        Arc::clone(&JOBS)
    }
}

pub(super) fn choice() {
    if let Some(app) = APP.get() {
        announce(app, "choice");
    }
}

pub(super) fn start(
    root: &ProfileRoot,
    jobs: Arc<Manager>,
    request: Request,
) -> Result<(), String> {
    #[cfg(test)]
    {
        let work = jobs.begin(root, &SENTENCES, request, true)?;
        PENDING.with(|slot| slot.replace(Some(work)));
        Ok(())
    }
    #[cfg(not(test))]
    {
        let app = APP.get().ok_or_else(|| connected_first(root))?;
        launch(app.clone(), root, jobs, request)
    }
}

pub(super) fn stop(root: &ProfileRoot, jobs: &Manager) {
    jobs.cancel();
    #[cfg(test)]
    if let Some(work) = PENDING.with(|slot| slot.take()) {
        let _ = jobs.process(root, work, |_, _| panic!("Unexpected AI request"), |_| {});
    }
    let _ = root;
}

fn announce(app: &AppHandle, kind: &str) {
    let _ = app.emit("t2e:language-packs", json!({"kind":kind}));
}

fn connected(root: &ProfileRoot) -> bool {
    runner(root).is_some_and(|runner| LocalRunnerReadiness.is_ready(Some(&root.0), runner))
}

#[tauri::command(async)]
pub fn language_pack_status(
    root: State<'_, ProfileRoot>,
    jobs: State<'_, Arc<Manager>>,
) -> Result<PackStatus, String> {
    jobs.status(&root, &SENTENCES, connected(&root))
}

#[tauri::command(async)]
pub fn start_language_pack(
    app: AppHandle,
    root: State<'_, ProfileRoot>,
    jobs: State<'_, Arc<Manager>>,
    request: Request,
) -> Result<(), String> {
    launch(app, &root, jobs.inner().clone(), request)
}

fn launch(
    app: AppHandle,
    root: &ProfileRoot,
    manager: Arc<Manager>,
    request: Request,
) -> Result<(), String> {
    let work = manager.begin(root, &SENTENCES, request, connected(root))?;
    let job = PackJob {
        code: work.checkpoint.pack.code.clone(),
        name: work.checkpoint.pack.name.clone(),
        done: work.checkpoint.processed.len(),
        total: SENTENCES.len(),
        running: true,
    };
    let root = ProfileRoot(root.0.clone());

    announce(&app, "started");
    std::thread::spawn(move || {
        let result = manager.process(
            &root,
            work,
            |ctx, opts| {
                if cfg!(test)
                    || crate::dev::isolated()
                    || std::env::var_os("T2E_PROFILE_ROOT").is_some()
                {
                    return Err(connected_first(&root));
                }
                crate::workspace::run_one_shot(&root.0, ctx, opts)
            },
            |done| {
                let mut progress = job.clone();
                progress.done = done;
                let _ = app.emit(
                    "t2e:language-packs",
                    json!({"kind":"progress","job":progress}),
                );
            },
        );
        let ready = result.is_ok() && !unfinished(&root).exists();
        let kind = if ready { "ready" } else { "stopped" };
        let _ = app.emit("t2e:language-packs", json!({"kind":kind,"code":job.code}));
    });
    Ok(())
}

#[tauri::command(async)]
pub fn cancel_language_pack(jobs: State<'_, Arc<Manager>>) -> Result<(), String> {
    jobs.cancel();
    Ok(())
}

#[tauri::command(async)]
pub fn delete_language_pack(
    app: AppHandle,
    root: State<'_, ProfileRoot>,
    jobs: State<'_, Arc<Manager>>,
    code: String,
) -> Result<(), String> {
    jobs.delete(&root, &code)?;
    announce(&app, "choice");
    Ok(())
}

#[tauri::command(async)]
pub fn choose_language(
    app: AppHandle,
    root: State<'_, ProfileRoot>,
    jobs: State<'_, Arc<Manager>>,
    code: String,
) -> Result<(), String> {
    jobs.choose(&root, &code)?;
    announce(&app, "choice");
    Ok(())
}
