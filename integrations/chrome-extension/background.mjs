import { attachBillingMenu } from "./billing-menu.mjs";
import identity from "./identity.json" with { type: "json" };
import { openRequestedTab } from "./open-tab.mjs";
import { PROTOCOL } from "./protocol.mjs";
const alarm = "t2e-browser-reconnect";
let current = null;
let generation = 0;
async function attach() {
  const epoch = ++generation;
  const local = await chrome.storage.local.get(["token", "paused"]);
  if (epoch !== generation) return;
  if (current?.token === local.token && !local.paused) return;
  const previous = current;
  current = null;
  previous?.port.disconnect();
  if (!local.token || local.paused) {
    await chrome.alarms.clear(alarm);
    return;
  }
  const port = chrome.runtime.connectNative(identity.host);
  const owner = { port, token: local.token };
  current = owner;
  port.onMessage.addListener((event) => {
    if (current !== owner) return;
    if (event.ok === false && (event.code === "revoked" || event.code === "paused")) {
      current = null;
      port.disconnect();
      void chrome.storage.local
        .get("token")
        .then((fresh) => {
          if (fresh.token === owner.token)
            return chrome.storage.local.set(
              event.code === "revoked"
                ? { token: null, paused: false, "t2e-page-reviews": [] }
                : { paused: true },
            );
        })
        .catch(() => {});
      void chrome.alarms.clear(alarm);
      return;
    }
    if (event.type === "openUrl") void openRequestedTab(chrome, owner.token, event).catch(() => {});
  });
  port.onDisconnect.addListener(() => {
    void chrome.runtime.lastError;
    if (current !== owner) return;
    current = null;
    void chrome.alarms.create(alarm, { delayInMinutes: 0.5 });
  });
  port.postMessage({ protocol: PROTOCOL, action: "listenOpen", token: local.token });
}
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && (changes.token || changes.paused)) void attach();
});
chrome.alarms.onAlarm.addListener(({ name }) => {
  if (name === alarm) void attach();
});
chrome.runtime.onStartup.addListener(() => {
  void attach();
});
chrome.runtime.onInstalled.addListener(() => {
  void attach();
});
void attach();

attachBillingMenu(chrome);
