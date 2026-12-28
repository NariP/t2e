import { errorMessage } from "@/lib/error-text";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { PERSONAL, setOrganizations } from "./lib/orgs";
import { applyProfileLanguage } from "./lib/profile-language";
import { startInSystemLanguage } from "./lib/system-language";
import { applyWindowChrome, isMacDesktopOverlay } from "./lib/window-chrome";

startInSystemLanguage();

async function mount() {
  const tauri = isTauri();
  const remote = location.pathname.startsWith("/remote");
  const query = new URLSearchParams(location.search);
  const auxiliary = query.has("pet") || (tauri && query.get("bar") === "1");
  const platform = navigator.platform || navigator.userAgent;
  applyWindowChrome(document, isMacDesktopOverlay({ tauri, remote, pet: auxiliary, platform }));
  if (tauri && !remote && !auxiliary) {
    const [directory, preferences, onboarding] = await Promise.all([
      invoke<{ organizations: { id: string; name: string }[]; current: string | null } | null>(
        "read_profile_section",
        { section: "organizations" },
      ),
      invoke<{ privacy?: { enabled: boolean; organizations: string[]; bots: string[] } } | null>(
        "read_profile_section",
        { section: "preferences" },
      ),
      invoke<{ language?: string; languagePack?: string } | null>("read_profile_section", {
        section: "onboarding",
      }),
    ]);
    await applyProfileLanguage(onboarding);
    const hidden = preferences?.privacy?.enabled ? preferences.privacy : undefined;
    const rows = directory?.organizations ?? [{ id: PERSONAL, name: "Personal" }];
    setOrganizations(
      rows.filter((row) => !hidden?.organizations.includes(row.id)),
      directory?.current,
    );
    const { setHiddenBots } = await import("./lib/host-workspace");
    setHiddenBots(hidden?.bots ?? []);
  }
  if (!remote && !auxiliary) {
    const { directoryStore } = await import("./features/organizations/store");
    const { preferencesStore } = await import("./features/organizations/preferences-store");
    const { visibleDirectory } = await import("./features/organizations/preferences");
    const { setHiddenBots } = await import("./lib/host-workspace");
    const refresh = () => {
      const raw = directoryStore.getSnapshot().value;
      const preferences = preferencesStore.getSnapshot().value;
      if (!raw || !preferences) return;
      const visible = visibleDirectory(raw, preferences.privacy);
      setOrganizations(visible.organizations, visible.current);
      setHiddenBots(preferences.privacy.enabled ? preferences.privacy.bots : []);
    };
    directoryStore.subscribe(refresh);
    preferencesStore.subscribe(refresh);
  }
  await import("./main");
}
void mount().catch((error) => {
  const root = document.getElementById("root");
  if (root)
    root.textContent = errorMessage(error, {
      en: "T2E could not open. Restart the app.",
      ko: "티투이를 열 수 없어요. 앱을 다시 실행해 주세요.",
    });
});
