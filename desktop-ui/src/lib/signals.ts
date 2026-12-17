import { afterCommand } from "./command-signals";
import { useWindowEvent } from "./use-event";
export type Signal<T> = {
  send: (detail: T) => void;
  useOn: (handler: (detail: T) => void, on?: boolean) => void;
  on: (handler: (detail: T) => void) => () => void;
};
function signal<T = void>(name: string): Signal<T> {
  const read = (event: Event) => (event as CustomEvent<T>).detail;
  return {
    send: (detail) => {
      window.dispatchEvent(new CustomEvent(name, { detail }));
    },
    useOn: (handler, on = true) => useWindowEvent(name, (event) => handler(read(event)), { on }),
    on: (handler) => {
      const listener = (event: Event) => handler(read(event));
      window.addEventListener(name, listener);
      return () => window.removeEventListener(name, listener);
    },
  };
}
export const signals = {
  warning: signal<{ message: string; detail?: string }>("t2e:warning"),
  generationChange: signal("t2e-generation-change"),
  workspaceChange: signal("t2e-workspace-change"),
  recordsChange: signal<string | undefined>("t2e-records-change"),
  vaultChange: signal("t2e-vault-change"),
  settingsChange: signal("t2e-settings-change"),
  connectorsChange: signal("t2e-connectors-change"),
  deploymentsChange: signal("t2e-deployments-change"),
  sessionsDeleted: signal<string[]>("t2e-sessions-deleted"),
  openRemotePage: signal<"deployments" | "memory" | "artifacts">("t2e-open-remote-page"),
  openBot: signal<string>("t2e-open-bot"),
  openBrowser: signal<{ org: string; url: string; id?: string; autofill?: boolean }>(
    "t2e-open-browser",
  ),
  openRoutine: signal<{ prompt?: string; title?: string }>("t2e-open-routine"),
  settingsTab: signal<string>("t2e-settings-tab"),
  assistantResume: signal<unknown>("t2e-assistant-resume"),
  captureSource: signal<unknown>("t2e-capture-source"),
  captureOpen: signal<unknown>("t2e-capture-open"),
  botHandoff: signal("t2e-bot-handoff"),
  uiRequest: signal<unknown>("t2e-ui-request"),
  addonRequest: signal<string>("t2e-addon-request"),
  terminalFocus: signal("t2e-terminal-focus"),
  navigate: signal<string>("t2e:navigate"),
  botSeen: signal("t2e-bot-seen"),
  openChatLink: signal<{ url: string; org: string }>("t2e:open-chat-link"),
  remoteSettings: signal("t2e:remote-settings"),
  compactionStart: signal<unknown>("t2e:compaction:start"),
  compactionEnd: signal<unknown>("t2e:compaction:end"),
  closeActiveTab: signal("t2e:close-active-tab"),
  openGuide: signal("t2e:open-guide"),
  browserOpen: signal("t2e:browser-open"),
  addonsChange: signal("t2e:addons"),
  workersChange: signal("t2e:workers"),
  noticeChange: signal<string>("t2e:notice-change"),
  guideChange: signal("t2e:guide"),
  language: signal<"en" | "ko">("t2e:language"),
  profileSync: signal("t2e:profile-sync"),
  runnerProfilesChange: signal("t2e:runner-profiles-change"),
  modelTiersChange: signal("t2e:model-tiers-change"),
};
export const publishOnSuccess = afterCommand((topic, detail) =>
  (signals[topic] as Signal<unknown>).send(detail),
);
