import { ignoreOptional } from "@/lib/error-text";
import { invoke, isTauri } from "@tauri-apps/api/core";
import React, { Suspense, lazy } from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { CapturePanelHost } from "./components/capture-panel";
import { ConnectionGuide } from "./components/connection-guide";
import { Timed } from "./components/render-probe";
import { ScreenFallback } from "./components/ui/error-line";
import { Toaster } from "./components/ui/toast";
import { debugOn, setDebug, watchDebug } from "./lib/debug";
import { startJankProbe } from "./lib/jank-probe";
import { restorePhonePack } from "./lib/phone-pack";
import { recoverPhone, reloadPhone } from "./lib/remote-visit";
import { startInSystemLanguage } from "./lib/system-language";
import { remoteWorkspace } from "./lib/workspace";
import "./index.css";
import "./dashboard.css";
import "./compact-composer.css";
import "./message-content.css";

const DesktopPet = lazy(() =>
  import("./components/desktop-pet").then((m) => ({ default: m.DesktopPet })),
);
const CommandBar = lazy(() => import("./components/command-bar"));
const RemoteApp = lazy(() => import("./components/remote-app"));

if (remoteWorkspace) restorePhonePack();
startInSystemLanguage();
const query = new URLSearchParams(location.search);
const isPetWindow = query.has("pet");
const isCommandBar = isTauri() && query.get("bar") === "1";
const isAuxiliary = isPetWindow || isCommandBar;
const shouldTrackJank = isTauri() && !remoteWorkspace && !isAuxiliary;
if (isCommandBar) {
  document.documentElement.style.background = "transparent";
  document.body.style.background = "transparent";
  document.body.style.minWidth = "0";
  document.body.style.overflow = "hidden";
}

if (shouldTrackJank) {
  let stop: (() => void) | undefined;
  const apply = (on: boolean) => {
    stop?.();
    stop = on
      ? startJankProbe((value) => {
          ignoreOptional(invoke("save_app_data", { key: "jank-probe", value }));
        })
      : undefined;
  };
  apply(debugOn());
  watchDebug((on) => {
    apply(on);
    ignoreOptional(invoke("save_app_data", { key: "debug", value: { on } }));
  });
  ignoreOptional(
    invoke<{ on?: boolean } | null>("read_app_data", { key: "debug" }).then((saved) => {
      if (saved && typeof saved.on === "boolean" && saved.on !== debugOn()) setDebug(saved.on);
    }),
  );
}
function renderWindow() {
  if (isCommandBar)
    return (
      <Suspense fallback={null}>
        <CommandBar />
      </Suspense>
    );
  if (isPetWindow)
    return (
      <Suspense fallback={null}>
        <DesktopPet />
      </Suspense>
    );
  if (remoteWorkspace)
    return (
      <ScreenFallback
        failed={{ ko: "화면을 그리지 못했어요.", en: "Couldn't draw this screen." }}
        onError={recoverPhone}
        onRetry={reloadPhone}
      >
        <Suspense fallback={null}>
          <RemoteApp />
        </Suspense>
      </ScreenFallback>
    );
  return (
    <Timed id="app">
      <ConnectionGuide>
        <ScreenFallback
          failed={{ ko: "화면을 그리지 못했어요.", en: "Couldn't draw this screen." }}
        >
          <App />
        </ScreenFallback>
      </ConnectionGuide>
    </Timed>
  );
}
const root = document.getElementById("root");
if (!root) throw Error("Missing #root");
ReactDOM.createRoot(root).render(
  <React.StrictMode>
    {renderWindow()}
    {!isAuxiliary && <CapturePanelHost />}
    {!isAuxiliary && <Toaster />}
  </React.StrictMode>,
);
