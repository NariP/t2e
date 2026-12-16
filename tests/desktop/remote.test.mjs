import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { build } from "esbuild";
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
import {ChatSuggestion} from "./components/suggestions-panel";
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
    assert.match(readFileSync("src-tauri/src/remote/rpc.rs", "utf8"), /"bot_suggestions"\s*=>/u);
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
