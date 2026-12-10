import { ignoreOptional } from "@/lib/error-text";
import { invoke, isTauri } from "@tauri-apps/api/core";
import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { CapturePanelHost } from "./components/capture-panel";
import { ConnectionGuide } from "./components/connection-guide";
import { DesktopPet } from "./components/desktop-pet";
import RemoteApp from "./components/remote-app";
import { Timed } from "./components/render-probe";
import { ScreenFallback } from "./components/ui/error-line";
import { Toaster } from "./components/ui/toast";
import { debugOn, setDebug, watchDebug } from "./lib/debug";
import { startJankProbe } from "./lib/jank-probe";
import { remoteWorkspace } from "./lib/workspace";
import "./index.css";
import "./dashboard.css";
import "./compact-composer.css";
import "./message-content.css";

if (isTauri() && !remoteWorkspace && !new URLSearchParams(location.search).has("pet")) {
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
const root = document.getElementById("root");
if (!root) throw Error("Missing #root");
ReactDOM.createRoot(root).render(
  <React.StrictMode>
    {new URLSearchParams(location.search).has("pet") ? (
      <DesktopPet />
    ) : remoteWorkspace ? (
      <RemoteApp />
    ) : (
      <Timed id="app">
        <ConnectionGuide>
          <ScreenFallback
            failed={{ ko: "화면을 그리지 못했어요.", en: "Couldn't draw this screen." }}
          >
            <App />
          </ScreenFallback>
        </ConnectionGuide>
      </Timed>
    )}
    {!new URLSearchParams(location.search).has("pet") && <CapturePanelHost />}
    {!new URLSearchParams(location.search).has("pet") && <Toaster />}
  </React.StrictMode>,
);
