import { createProfileClient } from "./client.mjs";
import { pageControls } from "./popup-page.mjs";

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
  el("status").textContent = status;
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
  try {
    await action();
    await refresh();
  } catch (error) {
    el("error").textContent = error.message;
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
    if (!tab?.url) throw new Error("Open this popup on an HTTP or HTTPS page");
    const { origin } = await client.shareTab(tab.url);
    el("error").textContent = `Shared ${origin}`;
  });
el("allowGroups").onclick = () =>
  act(async () => {
    const allowed = await chrome.permissions.request({ permissions: ["tabGroups"] });
    el("error").textContent = allowed
      ? "Conversation tab groups enabled."
      : "Grouping permission was declined.";
  });
void act(() => Promise.resolve());
