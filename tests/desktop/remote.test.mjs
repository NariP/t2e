import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { buildUi as build } from "../support/ui.mjs";
import { mountDesktop } from "./dom-fixture.mjs";

const src = resolve("desktop-ui/src");
const code = build({
  stdin: {
    resolveDir: src,
    loader: "tsx",
    contents: `
import {createRoot} from "react-dom/client";
import {botAlerts} from "./lib/bots";
window.botAlerts=botAlerts;
import {RemoteArtifacts} from "./components/remote-artifacts";
import {ChatGit} from "./components/chat-blocks/git";
window.artifacts=()=>createRoot(document.getElementById("root")).render(<RemoteArtifacts projectId="p" canEdit={false}/>);
window.git=()=>createRoot(document.getElementById("root")).render(<ChatGit card={{op:"rebase",result:"conflict",state:{branch:"b",base:"main",conflicts:["old"]}}} sessionId="s" canExecute/>);
import {ChatSuggestion} from "./components/suggestions-panel";
import {ChatAddonDraft} from "./components/chat-blocks/addon-draft";
import {ChatConnectorDraft} from "./components/chat-blocks/connector-draft";
import {notifyMacOnly} from "./components/mac-only";
import {Toaster} from "./components/ui/toast";
import {PanelOpener} from "./components/workbench";
import {openPhonePanel} from "./lib/phone-panels";
window.drafts=()=>createRoot(document.getElementById("root")).render(<PanelOpener open={(id,org)=>openPhonePanel(id,{},notifyMacOnly,org)}><ChatAddonDraft id="addon" canExecute/><ChatConnectorDraft id="connector" canExecute/><Toaster/></PanelOpener>);
window.openCard=(canExecute)=>createRoot(document.getElementById("root")).render(<ChatSuggestion id="proposal-1" canExecute={canExecute}/>);
`,
  },
  alias: { "@": src },
  bundle: true,
  write: false,
  jsx: "automatic",
  loader: {
    ".css": "empty",
    ".md": "text",
    ".woff2": "empty",
    ".svg": "dataurl",
    ".png": "dataurl",
    ".webp": "dataurl",
  },
  define: {
    "process.env.NODE_ENV": '"production"',
    "import.meta.env.DEV": "false",
    "import.meta.env.MODE": '"test"',
  },
});
for (const action of ["accept", "dismiss", "read"]) {
  test(`phone suggestion card sends registered RPC commands for ${action}`, async (t) => {
    const view = mountDesktop(
      (await code).outputFiles[0].text,
      {},
      { path: "/remote", visible: true },
    );
    t.after(() => view.close());
    const w = view.doc.defaultView;
    const ops = [];
    const card = {
      id: "proposal-1",
      kind: "bot",
      title: "Planner",
      summary: "Plan",
      projectIds: [],
      status: "new",
      evidence: [],
    };
    let pending = true;
    w.fetch = async (url, init) => {
      assert.equal(url, "/api/rpc");
      const { command, args } = JSON.parse(init.body);
      if (command !== "bot_suggestions") return { ok: true, json: async () => ({ result: {} }) };
      ops.push(args.operation);
      let result = {};
      if (args.operation === "list") result = pending ? [card] : [];
      else {
        assert.equal(args.id, card.id);
        if (args.operation === "draft")
          result = { kind: "bot", name: card.title, responsibility: card.summary };
        else {
          if (args.operation === "accept") assert.equal(args.patch.name, "Planner");
          pending = false;
        }
      }
      return { ok: true, json: async () => ({ result }) };
    };
    w.openCard(action !== "read");
    await view.find(() => view.doc.querySelector(".suggestions-list article"), "suggestion");
    if (action === "read") {
      assert.ok([...view.doc.querySelectorAll(".bot-actions button")].every((b) => b.disabled));
      assert.deepEqual(ops, ["list"]);
    } else {
      if (action === "accept") {
        await view.click("고쳐서 만들기");
        await view.click("이대로 만들기");
        assert.ok(ops.includes("draft"));
      } else await view.click("숨기기");
      await view.find(
        () => !view.doc.querySelector(".suggestions-list article"),
        "handled suggestion",
      );
      assert.ok(ops.includes(action));
    }
  });
}

test("bot alert list matches subscription cursor, Slack reply and pause state", async (t) => {
  const view = mountDesktop(
    (await code).outputFiles[0].text,
    {},
    { path: "/remote", visible: true },
  );
  t.after(() => view.close());
  const bot = {
    status: "active",
    watchAfter: { sl: 1 },
    watch: { sources: ["sl"], importantOnly: true },
  };
  const item = {
    service: "slack",
    sourceId: "sl",
    important: true,
    archived: false,
    read: false,
    title: "Hello",
    reason: "reply",
  };
  const notices = [
    { ...item, id: "1" },
    { ...item, id: "2", reason: "important" },
    { ...item, id: "3" },
  ];
  const alerts = view.doc.defaultView.botAlerts;
  assert.deepEqual(
    Array.from(alerts(bot, notices), (n) => n.id),
    ["3"],
  );
  assert.equal(alerts({ ...bot, status: "paused" }, notices).length, 0);
});

async function mountedPhone(t, reply) {
  const view = mountDesktop(
    (await code).outputFiles[0].text,
    {},
    { path: "/remote", visible: true },
  );
  t.after(() => view.close());
  const w = view.doc.defaultView;
  w.fetch = async (_url, init) => ({
    ok: true,
    json: async () => ({ result: reply(JSON.parse(init.body)) }),
  });
  return { view, w };
}
test("read-only phone opens snapshots without create or refresh", async (t) => {
  const { view, w } = await mountedPhone(t, ({ command }) =>
    command === "preview_list"
      ? [{ id: "saved", name: "Saved", files: [], modified: 1 }]
      : [{ name: "Media", path: "media", size: 1024 }],
  );
  w.artifacts();
  await view.find(
    () => view.doc.querySelectorAll(".remote-artifact-row").length === 2,
    "media loaded",
  );
  assert.deepEqual(
    [...view.doc.querySelectorAll(".remote-artifact-row button")].map((b) => b.textContent.trim()),
    ["열기"],
  );
});
test("continuing a git conflict reports conflict without success", async (t) => {
  const { view, w } = await mountedPhone(t, ({ args }) =>
    args.token ? { result: "conflict" } : { token: "t", subject: {} },
  );
  w.confirm = () => true;
  w.git();
  await view.click("continue");
  await view.find(
    () => view.doc.querySelector("output") || view.doc.querySelector("[role=alert]"),
    "continue response",
  );
  assert.ok(!view.doc.querySelector("output"));
  assert.match(view.doc.querySelector("[role=alert]").textContent, /conflict/u);
});
test("export and account setup keep their buttons on the phone and say they need the Mac", async (t) => {
  const context = { org: "personal", project: null };
  const manifest = { name: "Sample", version: "1.0.0", panels: [], actions: [] };
  const draft = (kind, rest) => ({
    kind,
    context,
    bundle: { manifest: { ...manifest, kind }, files: {} },
    ...rest,
  });
  const commands = [];
  const { view, w } = await mountedPhone(t, ({ command }) => {
    commands.push(command);
    return command === "addon_draft_review"
      ? draft("addon", { id: "addon", state: "saved", artifactId: "saved-addon" })
      : draft("connector", { id: "connector", state: "draft", requiresAuth: true, accounts: [] });
  });
  w.drafts();
  await view.click("내보내기");
  await view.find(
    () => view.doc.body.textContent.includes("내보내기 · Mac 전용 기능이에요"),
    "export needs the Mac",
  );
  await view.click("키 등록 열기");
  await view.find(
    () => /키[^·]* · Mac 전용 기능이에요/u.test(view.doc.body.textContent),
    "account setup needs the Mac",
  );
  assert.deepEqual(commands.sort(), ["addon_draft_review", "connector_draft_review"]);
});
