import { display } from "./dashboard.mjs";
import { phoneDictation } from "./dictation.mjs";
import { installUi } from "./install.mjs";
const el = (id) => document.getElementById(id);
let currentThread = null;
let requests = 0;
let threads = [];
const speech = phoneDictation({
  Speech: window.SpeechRecognition ?? window.webkitSpeechRecognition,
  current: () => (el("draft").hidden ? null : currentThread),
  read: () => el("draft").elements.draft.value,
  write: (text) => {
    el("draft").elements.draft.value = text;
  },
  error: (reason) => {
    el("status").textContent = reason;
  },
});
el("dictate").onclick = () => speech.start(navigator.language);
window.addEventListener("pagehide", speech.stop);
function reset() {
  ++requests;
  el("workspace").hidden = true;
  el("deployment-option").hidden = true;
  el("group").value = "";
  el("conversation").hidden = true;
  el("pair").hidden = false;
  el("title").textContent = "";
  el("messages").replaceChildren();
  el("threads").replaceChildren();
  el("dashboard").replaceChildren();
  el("draft").reset();
  el("draft").hidden = true;
  speech.stop();
  currentThread = null;
  threads = [];
}
async function post(url, body) {
  const res = await fetch(url, {
    method: "POST",
    credentials: "same-origin",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (res.status === 401) reset();
  const value = await res.json();
  if (!res.ok) throw new Error(value.error || "Request failed");
  return value;
}
async function act(work) {
  el("status").textContent = "";
  try {
    await work();
  } catch (e) {
    el("status").textContent = e.message;
  }
}
async function openThread(thread) {
  speech.stop();
  const epoch = ++requests;
  const data = await post("/api/command", { kind: "read", id: thread.id });
  if (epoch !== requests) return;
  currentThread = thread.id;
  el("title").textContent = thread.title;
  el("messages").replaceChildren(
    ...data.messages.map((message) => {
      const row = document.createElement("li");
      const role = document.createElement("strong");
      role.textContent = message.role;
      const body = document.createElement("p");
      body.textContent = message.text;
      row.append(role, body);
      return row;
    }),
  );
  el("draft").hidden = !data.writable;
  el("draft").elements.draft.value = data.draft;
  el("conversation").hidden = false;
}
function renderThreads() {
  const list = threads.filter((thread) => !el("group").value || thread.kind === el("group").value);
  el("threads").replaceChildren(
    ...list.map((thread) => {
      const row = document.createElement("li");
      const button = document.createElement("button");
      button.textContent = `${thread.space} · ${thread.title}`;
      button.onclick = () => act(() => openThread(thread));
      row.append(button);
      return row;
    }),
  );
  if (!list.length) el("status").textContent = "No conversations in this view.";
}
async function viewGroup() {
  const kind = el("group").value;
  const epoch = ++requests;
  speech.stop();
  currentThread = null;
  el("conversation").hidden = true;
  el("dashboard").replaceChildren();
  el("status").textContent = "";
  if (!["today", "board", "notices", "decisions", "deployments"].includes(kind)) {
    renderThreads();
    return;
  }
  el("threads").replaceChildren();
  const date = new Date();
  const day = [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0"),
  ].join("-");
  const data = await post("/api/command", kind === "today" ? { kind, day } : { kind });
  if (epoch === requests)
    display(el("dashboard"), kind, data, (request) =>
      act(async () => {
        if (request.kind === "resolveDeployment") {
          const response = await post("/api/deployments/resolve", {
            id: request.id,
            approve: request.approve,
          });
          if (response.state === "unconfirmed" || response.state === "sending")
            el("status").textContent = "Check the provider before taking further action.";
        } else await post("/api/command", request);
        if (epoch === requests) await viewGroup();
      }),
    );
}
async function refresh() {
  const epoch = ++requests;
  const data = await post("/api/command", { kind: "threads" });
  if (epoch !== requests) return;
  threads = data.threads;
  el("deployment-option").hidden = !data.deploymentApprovals;
  if (!data.deploymentApprovals && el("group").value === "deployments") el("group").value = "";
  el("pair").hidden = true;
  el("workspace").hidden = false;
  el("conversation").hidden = true;
  speech.stop();
  currentThread = null;
  await viewGroup();
}
el("refresh").onclick = () => act(refresh);
el("group").onchange = () => act(viewGroup);
el("pair").onsubmit = (event) => {
  event.preventDefault();
  const data = new FormData(event.currentTarget);
  void act(async () => {
    await post("/api/pair", { code: data.get("code").trim(), name: data.get("name").trim() });
    el("pair").reset();
    await refresh();
  });
};
el("draft").onsubmit = (event) => {
  event.preventDefault();
  const text = new FormData(event.currentTarget).get("draft");
  if (currentThread)
    void act(async () => {
      await post("/api/command", { kind: "draft", id: currentThread, text });
      el("status").textContent = "Draft saved.";
    });
};
installUi(window);
void act(refresh);
