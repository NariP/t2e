use tauri::{
    menu::{Menu, MenuEvent, MenuItem, MenuItemKind, Submenu},
    AppHandle, Manager, Wry,
};

const CLOSE_TAB: &str = "close-active-tab";
const COMMAND_BAR: &str = "open-command-bar";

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
    let close_tab = MenuItem::with_id(app, CLOSE_TAB, "탭 닫기", true, Some("CmdOrCtrl+W"))?;
    #[cfg(target_os = "macos")]
    let command_bar =
        MenuItem::with_id(app, COMMAND_BAR, "티이 오버레이 열기", true, None::<&str>)?;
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
    use super::closes_window;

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
