import { createProfileClient } from "./client.mjs";
import { pageControls } from "./popup-page.mjs";

const message = (key, ...values) => chrome.i18n.getMessage(key, values);
document.documentElement.lang = chrome.i18n.getUILanguage();
for (const element of document.querySelectorAll("[data-message]"))
  element.textContent = message(element.dataset.message);
const statusLabels = {
  paired: message("connected"),
  paused: message("paused"),
  unpaired: message("pairingNeeded"),
  disconnected: message("pairingNeeded"),
};
const webTabHint = message("webTab");
const errors = new Map([
  ["Invalid or expired pairing code", message("expired")],
  ["Pair this profile first", message("pairFirst")],
  ["Profile disconnected", message("disconnected")],
  ["Profile is paused", message("resumeProfile")],
  ["Profile paused", message("resumeProfile")],
  ["Only HTTP(S) URLs without embedded credentials are supported", webTabHint],
]);

const client = createProfileClient({
  read: () => chrome.storage.local.get(["token", "paused"]),
  write: (values) => chrome.storage.local.set(values),
  send: (host, body) => chrome.runtime.sendNativeMessage(host, body),
});
const el = (id) => document.getElementById(id);
const pageEnabled = pageControls(
  chrome,
  document,
  async () => (await client.status()) === "paired",
);
async function refresh() {
  const status = await client.status();
  el("status").textContent = Object.hasOwn(statusLabels, status) ? statusLabels[status] : status;
  const paired = status === "paired" || status === "paused";
  el("pair").hidden = paired;
  el("controls").hidden = !paired;
  el("pause").hidden = status !== "paired";
  el("resume").hidden = status !== "paused";
  el("shareTab").disabled = status !== "paired";
  pageEnabled(status === "paired");
}
async function act(action) {
  el("error").textContent = "";
  el("error").removeAttribute("data-error");
  try {
    if (action) await action();
    await refresh();
  } catch (error) {
    if (!action) el("status").textContent = message("failed");
    el("error").dataset.error = "";
    el("error").textContent = errors.get(error.message) ?? message("unavailable");
  }
}
el("pair").onsubmit = (e) => {
  e.preventDefault();
  const code = new FormData(e.currentTarget).get("code");
  void act(async () => {
    await client.pair(code);
    el("pair").reset();
  });
};
for (const key of ["pause", "resume", "revoke"]) el(key).onclick = () => act(() => client[key]());
el("shareTab").onclick = () =>
  act(async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.url) {
      el("error").dataset.error = "";
      el("error").textContent = webTabHint;
      return;
    }
    const { origin } = await client.shareTab(tab.url);
    el("error").textContent = message("shared", origin);
  });
void act();
