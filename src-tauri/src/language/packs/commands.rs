use super::*;
use crate::workspace::model::fallback::{LocalRunnerReadiness, RunnerReadiness};
use std::sync::Arc;
use tauri::{AppHandle, Emitter, State};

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
    let work = jobs.begin(&root, &SENTENCES, request, connected(&root))?;
    let job = PackJob {
        code: work.checkpoint.pack.code.clone(),
        name: work.checkpoint.pack.name.clone(),
        done: work.checkpoint.processed.len(),
        total: SENTENCES.len(),
        running: true,
    };
    let root = ProfileRoot(root.0.clone());
    let manager = jobs.inner().clone();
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
