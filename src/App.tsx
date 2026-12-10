import { listen } from "@tauri-apps/api/event";
import { useEffect, useState } from "react";
import { readProfileSection } from "./bridge/profile";
import { HeaderTools } from "./components/shell/HeaderTools";
import { Navigation, type Route, routes } from "./components/shell/Navigation";
import { AddonDock } from "./features/artifacts/AddonDock";
import ArtifactsPanel from "./features/artifacts/ArtifactsPanel";
import BrowserPanel from "./features/browser/Panel";
import type { Destination } from "./features/desktop-addons/Pet";
import { requestPetDestination } from "./features/desktop-addons/pet-events";
import InboxPanel from "./features/inbox/InboxPanel";
import JobsPanel from "./features/jobs/Panel";
import { BrowserConnections, Onboarding } from "./features/onboarding/Onboarding";
import { MeasuredView } from "./features/organizations/MeasuredView";
import Organizations from "./features/organizations/Panel";
import Preferences, { PreferenceEffects } from "./features/organizations/PreferencesPanel";
import { VaultControls } from "./features/organizations/VaultControls";
import { OrganizationLanguage } from "./features/organizations/language";
import { usePreferences } from "./features/organizations/preferences-store";
import RemotePanel from "./features/remote/Panel";
import { RoutinesPanel } from "./features/routines/Panel";
import StoragePanel, { ReleaseButton } from "./features/storage/StoragePanel";
import type { MaintenanceRequest } from "./features/storage/chat";
import { UsagePanel } from "./features/usage/Panel";
import { InstalledTool } from "./features/workbench/InstalledTool";
import Workspace from "./features/workspace/Panel";
import { JournalPage, SkillsPage } from "./features/workspace/UtilityPages";

type Language = "en" | "ko";

function currentRoute(): Route {
  const fragment = window.location.hash.slice(1).split("?")[0];
  return Object.hasOwn(routes, fragment) ? (fragment as Route) : "onboarding";
}

function navigate(route: Route) {
  window.location.hash = route;
}

export function App() {
  const [route, setRoute] = useState(currentRoute);
  const prefs = usePreferences();
  const visibility = prefs.value?.privacy.enabled
    ? JSON.stringify([prefs.value.privacy.organizations, prefs.value.privacy.bots])
    : "";
  const [language, setLanguage] = useState<Language>("en");
  const [request, setRequest] = useState<MaintenanceRequest | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    let changed = false;
    readProfileSection<{ language?: Language }>("onboarding")
      .then((state) => {
        if (active && !changed && (state?.language === "ko" || state?.language === "en")) {
          setLanguage(state.language);
          if (!window.location.hash) navigate("today");
        }
      })
      .catch((reason: unknown) => {
        if (active) setError(String(reason));
      });
    function applyLanguage(event: Event) {
      const next = (event as CustomEvent<unknown>).detail;
      if (next === "ko" || next === "en") {
        changed = true;
        setLanguage(next);
      }
    }
    const internals = (window as Window & { __TAURI_INTERNALS__?: { transformCallback?: unknown } })
      .__TAURI_INTERNALS__;
    const stopPet =
      typeof internals?.transformCallback === "function"
        ? listen<Destination>("t2e:pet-open", (e) => requestPetDestination(e.payload)).catch(
            () => undefined,
          )
        : undefined;
    function applyRoute() {
      setRoute(currentRoute());
    }
    function openMaintenance(event: Event) {
      const next = (event as CustomEvent<MaintenanceRequest>).detail;
      if (next?.kind === "storage" || next?.kind === "sleep") {
        setRequest(next);
        navigate("storage");
      }
    }
    window.addEventListener("hashchange", applyRoute);
    window.addEventListener("t2e:language", applyLanguage);
    window.addEventListener("t2e:maintenance", openMaintenance);
    return () => {
      active = false;
      void stopPet?.then((stop) => stop?.());
      window.removeEventListener("hashchange", applyRoute);
      window.removeEventListener("t2e:language", applyLanguage);
      window.removeEventListener("t2e:maintenance", openMaintenance);
    };
  }, []);
  useEffect(() => {
    document.documentElement.lang = language;
  }, [language]);

  return (
    <div className="app-shell sidebar-collapsed icon-rail compact-shell">
      <PreferenceEffects />
      {window.location.pathname.endsWith("/host.html") && (
        <a className="host-return" href="/#home">
          {language === "ko" ? "티투이로 돌아가기" : "Return to t2e"}
        </a>
      )}
      <Navigation
        route={route}
        ko={language === "ko"}
        onNavigate={(item) => {
          if (item === "storage") setRequest(null);
          navigate(item);
        }}
      />
      <div className="main-shell">
        <header className="topbar">
          <time className="header-date">
            {new Date().toLocaleDateString(language === "ko" ? "ko-KR" : "en-US", {
              month: "long",
              day: "numeric",
              weekday: "long",
            })}
          </time>
          <div className="topbar-right">
            <ReleaseButton language={language} />
            <HeaderTools ko={language === "ko"} onNavigate={navigate} />
          </div>
        </header>
        <main
          className={`surface page-${route === "today" ? "home" : route} ${["workspace", "today", "projects", "bots"].includes(route) ? "" : "utility-page"}`}
          id="content"
        >
          {prefs.value && (
            <MeasuredView key={visibility} view={route} enabled={prefs.value.debug}>
              {error && <p role="alert">{error}</p>}
              {route === "onboarding" && <Onboarding />}
              {route === "inbox" && <InboxPanel language={language} />}
              {(route === "workspace" ||
                route === "projects" ||
                route === "bots" ||
                route === "today") && <Workspace key={route} view={route} language={language} />}
              {route === "journal" && <JournalPage ko={language === "ko"} />}
              {route === "skills" && <SkillsPage ko={language === "ko"} />}
              {route === "routines" && <RoutinesPanel language={language} />}
              {route === "vault" && (
                <section className="settings-panel">
                  <h2>{routes.vault[language === "ko" ? 1 : 0]}</h2>
                  <OrganizationLanguage.Provider value={language}>
                    <VaultControls />
                  </OrganizationLanguage.Provider>
                  <Organizations language={language} />
                </section>
              )}
              {route === "connectors" && <ArtifactsPanel ko={language === "ko"} />}
              {(route === "creative" || route === "deployments") && (
                <InstalledTool
                  id={route === "creative" ? "create" : "deployments"}
                  ko={language === "ko"}
                />
              )}
              {route === "usage" && <UsagePanel language={language} />}
              {route === "settings" && <Preferences language={language} />}
              {route === "organizations" && <Organizations language={language} />}
              {route === "jobs" && (
                <>
                  <JobsPanel language={language} />
                  <RoutinesPanel language={language} />
                </>
              )}
              {route === "remote" && <RemotePanel language={language} />}
              {route === "browser" && (
                <>
                  <BrowserPanel language={language} />
                  <BrowserConnections />
                </>
              )}
              {route === "artifacts" && <ArtifactsPanel ko={language === "ko"} />}
              {route === "storage" && <StoragePanel language={language} request={request} />}
              <AddonDock />
            </MeasuredView>
          )}
          {prefs.error && <p role="alert">{prefs.error}</p>}
        </main>
      </div>
    </div>
  );
}
