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

pub fn bundle_identifier_from_plist(plist: &str) -> &'static str {
    let key = "<key>CFBundleIdentifier</key>";
    let Some(pos) = plist.find(key) else {
        return "app.t2e.desktop";
    };
    let rest = &plist[pos + key.len()..];
    let Some(start) = rest.find("<string>") else {
        return "app.t2e.desktop";
    };
    let value_start = &rest[start + "<string>".len()..];
    let Some(end) = value_start.find("</string>") else {
        return "app.t2e.desktop";
    };
    if value_start[..end].trim() == "app.t2e.desktop.dev" {
        "app.t2e.desktop.dev"
    } else {
        "app.t2e.desktop"
    }
}

pub fn bundle_identifier() -> &'static str {
    std::env::current_exe()
        .map(|exe| bundle_identifier_for(&exe))
        .unwrap_or("app.t2e.desktop")
}
pub(crate) fn bundle_identifier_for(exe: &std::path::Path) -> &'static str {
    let plist_path = exe
        .parent()
        .and_then(|p| p.parent())
        .map(|contents| contents.join("Info.plist"));
    let Some(path) = plist_path else {
        return "app.t2e.desktop";
    };
    match std::fs::read_to_string(path) {
        Ok(contents) => bundle_identifier_from_plist(&contents),
        Err(_) => "app.t2e.desktop",
    }
}

pub fn permits(command: &str) -> bool {
    matches!(
        command,
        "inbox_action"
            | "collector_status"
            | "get_usage"
            | "usage_refresh_quota"
            | "usage_balances"
            | "today_overview"
            | "today_control"
            | "routines_control"
            | "read_app_data"
            | "save_app_data"
            | "mutate_app_record"
            | "choose_language"
            | "cancel_language_pack"
            | "delete_language_pack"
            | "language_pack_status"
            | "read_language_pack"
            | "read_profile_section"
            | "write_profile_section"
            | "workspace_query"
            | "workspace_mutate"
            | "engines_status"
            | "runner_profiles_status"
            | "onboarding_candidates"
            | "chrome_pair_status"
            | "storage_notice"
            | "system_status"
            | "change_events_active"
            | "command_bar_state"
            | "command_bar_dismiss"
            | "command_bar_clear"
            | "command_bar_pick"
            | "command_bar_prefetch"
            | "command_bar_fit"
            | "command_bar_drag"
            | "command_bar_input"
            | "command_bar_draft"
            | "command_bar_reset"
            | "command_bar_set"
            | "sleep_settings"
            | "release_status"
            | "media_begin"
            | "media_append"
            | "media_finish"
            | "media_abort"
            | "media_selection"
            | "media_list"
            | "media_chunk"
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
            "choose_language",
            "cancel_language_pack",
            "delete_language_pack",
            "language_pack_status",
            "read_language_pack",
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
            "release_install",
            "run_artifact_action",
            "sleep_manual",
            "schedule_job",
            "future-command",
        ] {
            assert!(!permits(action), "{action}");
        }
    }

    #[test]
    fn bundle_identifier_defaults_to_release_and_recognizes_dev_plist() {
        let dev_plist =
            "<dict><key>CFBundleIdentifier</key><string>app.t2e.desktop.dev</string></dict>";
        let release_plist =
            "<dict><key>CFBundleIdentifier</key><string>app.t2e.desktop</string></dict>";
        let other_plist = "<dict><key>CFBundleName</key><string>t2e.Dev</string></dict>";
        assert_eq!(
            bundle_identifier_from_plist(dev_plist),
            "app.t2e.desktop.dev"
        );
        assert_eq!(
            bundle_identifier_from_plist(release_plist),
            "app.t2e.desktop"
        );
        assert_eq!(bundle_identifier_from_plist(other_plist), "app.t2e.desktop");
    }
}
