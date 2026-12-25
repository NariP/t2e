use crate::language::Language;
use tauri::{
    menu::{Menu, MenuEvent, MenuItem, MenuItemKind, Submenu},
    AppHandle, Manager, Wry,
};

const CLOSE_TAB: &str = "close-active-tab";
const COMMAND_BAR: &str = "open-command-bar";

#[derive(Debug, PartialEq, Eq)]
struct Labels {
    close_tab: &'static str,
    open_overlay: &'static str,
}

fn labels(language: Language) -> Labels {
    Labels {
        close_tab: language.text("Close tab", "탭 닫기"),
        open_overlay: language.text("Open Tii Overlay", "티이 오버레이 열기"),
    }
}

fn launch_language(app: &AppHandle) -> Language {
    app.path()
        .app_data_dir()
        .ok()
        .and_then(|primary| {
            crate::dev::profile_path(
                &primary,
                std::env::var_os("T2E_PROFILE_ROOT").map(std::path::PathBuf::from),
                crate::dev::isolated(),
            )
            .ok()
        })
        .map_or_else(Language::system, |root| Language::read(&root))
}

fn closes_window(text: &str) -> bool {
    text.replace('&', "").trim().starts_with("Close")
}

fn without_close(menu: &Submenu<Wry>) -> tauri::Result<bool> {
    let mut removed = false;
    for item in menu.items()? {
        if let MenuItemKind::Predefined(entry) = &item {
            if closes_window(&entry.text()?) {
                menu.remove(entry)?;
                removed = true;
            }
        }
    }
    Ok(removed)
}

pub fn build(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    let menu = Menu::default(app)?;
    let labels = labels(launch_language(app));
    let close_tab = MenuItem::with_id(app, CLOSE_TAB, labels.close_tab, true, Some("CmdOrCtrl+W"))?;
    #[cfg(target_os = "macos")]
    let command_bar = MenuItem::with_id(app, COMMAND_BAR, labels.open_overlay, true, None::<&str>)?;
    let mut placed = false;
    for item in menu.items()? {
        let MenuItemKind::Submenu(submenu) = item else {
            continue;
        };
        if without_close(&submenu)? && !placed {
            submenu.prepend(&close_tab)?;
            #[cfg(target_os = "macos")]
            submenu.prepend(&command_bar)?;
            placed = true;
        }
    }
    Ok(menu)
}

pub fn handle(app: &AppHandle, event: &MenuEvent) {
    if event.id().as_ref() == COMMAND_BAR {
        crate::command_bar::open(app);
        return;
    }
    if event.id().as_ref() != CLOSE_TAB {
        return;
    }
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.eval("window.dispatchEvent(new Event('t2e:close-active-tab'))");
    }
}

#[cfg(test)]
mod tests {
    use super::{closes_window, labels, Labels};
    use crate::language::Language;

    #[test]
    fn the_added_entries_are_named_in_the_display_language() {
        assert_eq!(
            labels(Language::English),
            Labels {
                close_tab: "Close tab",
                open_overlay: "Open Tii Overlay",
            }
        );
        assert_eq!(
            labels(Language::Korean),
            Labels {
                close_tab: "탭 닫기",
                open_overlay: "티이 오버레이 열기",
            }
        );
    }

    #[test]
    fn only_the_entries_that_close_the_window_are_replaced() {
        for text in ["Close Window", "&Close Window", "Close"] {
            assert!(closes_window(text), "{text}");
        }
        for text in ["Minimize", "Quit t2e", "Hide t2e", "Copy"] {
            assert!(!closes_window(text), "{text}");
        }
    }
}
