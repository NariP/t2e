pub fn profile_path(
    primary: &std::path::Path,
    requested: Option<std::path::PathBuf>,
    isolated: bool,
) -> std::io::Result<std::path::PathBuf> {
    use std::io::{Error, ErrorKind};
    if !isolated {
        return Ok(requested.unwrap_or_else(|| primary.to_owned()));
    }
    let requested = requested.ok_or_else(|| {
        Error::new(
            ErrorKind::InvalidInput,
            "Choose a separate development profile.",
        )
    })?;
    let copy = requested.canonicalize()?;
    if !copy.is_dir() {
        return Err(Error::new(
            ErrorKind::InvalidInput,
            "Choose a development profile folder.",
        ));
    }
    let parent = primary
        .parent()
        .ok_or_else(|| Error::new(ErrorKind::InvalidInput, "Invalid primary profile."))?;
    let main = if primary.exists() {
        primary.canonicalize()?
    } else if parent.exists() {
        parent.canonicalize()?.join(
            primary
                .file_name()
                .ok_or_else(|| Error::new(ErrorKind::InvalidInput, "Invalid primary profile."))?,
        )
    } else {
        primary.to_owned()
    };
    if copy.starts_with(&main) || main.starts_with(&copy) {
        return Err(Error::new(
            ErrorKind::InvalidInput,
            "Keep the development profile separate from the primary profile.",
        ));
    }
    Ok(copy)
}

pub fn isolated() -> bool {
    std::env::var_os("T2E_DEV_INSTANCE").is_some_and(|v| v == "1")
}

pub fn permits(command: &str) -> bool {
    matches!(
        command,
        "inbox_action"
            | "collector_status"
            | "usage_tokens"
            | "get_usage"
            | "usage_refresh_quota"
            | "usage_balances"
            | "today_overview"
            | "today_control"
            | "routines_control"
            | "read_app_data"
            | "save_app_data"
            | "mutate_app_record"
            | "read_profile_section"
            | "write_profile_section"
            | "workspace_query"
            | "workspace_mutate"
            | "engines_status"
            | "runner_profiles_status"
            | "onboarding_candidates"
            | "chrome_pair_status"
            | "storage_report"
            | "storage_preview"
            | "storage_clean"
            | "storage_notice"
            | "system_status"
            | "change_events_active"
            | "sleep_settings"
            | "release_status"
            | "media_begin"
            | "media_append"
            | "media_finish"
            | "media_abort"
            | "media_selection"
            | "media_list"
            | "media_chunk"
            | "archived_report"
            | "archived_preview"
            | "archived_clean"
            | "ticket_review"
            | "ticket_commit"
            | "ticket_cancel"
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn development_requires_its_own_existing_folder() {
        let dir = tempfile::tempdir().unwrap();
        let main = dir.path().join("primary");
        let copy = dir.path().join("copy");
        std::fs::create_dir(&main).unwrap();
        std::fs::create_dir(&copy).unwrap();
        let link = dir.path().join("alias");
        std::os::unix::fs::symlink(&main, &link).unwrap();
        let nested = main.join("nested");
        std::fs::create_dir(&nested).unwrap();
        for choice in [
            None,
            Some(main.clone()),
            Some(nested),
            Some(link),
            Some(dir.path().to_owned()),
        ] {
            assert!(profile_path(&main, choice, true).is_err());
        }
        assert_eq!(
            profile_path(&main, Some(copy.clone()), true).unwrap(),
            copy.canonicalize().unwrap()
        );
        assert_eq!(profile_path(&main, None, false).unwrap(), main);
    }

    #[test]
    fn copied_profile_can_edit_local_data_but_denies_external_or_unknown_commands() {
        for action in [
            "workspace_query",
            "workspace_mutate",
            "read_profile_section",
            "write_profile_section",
            "media_chunk",
        ] {
            assert!(permits(action), "{action}");
        }
        for action in [
            "workspace_run",
            "onboarding_connect",
            "onboarding_login_start",
            "onboarding_login_cancel",
            "onboarding_login_submit_code",
            "chrome_pair_start",
            "store_key",
            "clone_git_repository",
            "project_github_account",
            "release_install",
            "run_artifact_action",
            "sleep_manual",
            "schedule_job",
            "future-command",
        ] {
            assert!(!permits(action), "{action}");
        }
    }
}
