import { createProfileClient } from "./client.mjs";
import { pageControls } from "./popup-page.mjs";

const statusLabels = {
  paired: "연결됨",
  paused: "일시정지됨",
  unpaired: "연결 필요",
  disconnected: "연결 필요",
};
const webTabHint = "웹페이지(HTTP/HTTPS) 탭에서 열어 주세요.";
const errors = new Map([
  [
    "Invalid or expired pairing code",
    "연결 코드가 올바르지 않거나 만료됐어요. 티투이에서 코드를 다시 확인해 주세요.",
  ],
  ["Pair this profile first", "먼저 이 Chrome 프로필을 연결해 주세요."],
  ["Profile disconnected", "이 Chrome 프로필의 연결이 해제됐어요."],
  ["Profile is paused", "일시정지된 프로필을 다시 연결해 주세요."],
  ["Profile paused", "일시정지된 프로필을 다시 연결해 주세요."],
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
    if (!action) el("status").textContent = "확인 실패";
    el("error").dataset.error = "";
    el("error").textContent =
      errors.get(error.message) ?? "티투이와 통신하지 못했어요. 앱을 열고 다시 시도해 주세요.";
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
    el("error").textContent = `공유 완료: ${origin}`;
  });
el("allowGroups").onclick = () =>
  act(async () => {
    const allowed = await chrome.permissions.request({ permissions: ["tabGroups"] });
    el("error").toggleAttribute("data-error", !allowed);
    el("error").textContent = allowed ? "대화 탭 그룹을 허용했어요." : "탭 그룹 권한이 거절됐어요.";
  });
void act();
