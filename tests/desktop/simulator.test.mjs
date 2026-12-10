import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ui } from "./addon-helpers.mjs";
import { openApp } from "./app.mjs";
import { dom, models, projectWith, until } from "./conversation-helpers.mjs";
import { cleanup } from "./fixture-host.mjs";

const organizations = {
  organizations: [{ id: "personal", name: "Personal", color: "#487b69" }],
  current: "personal",
  accounts: [],
  defaults: [],
};
const frame =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

function device({ failHandoff = false } = {}) {
  const calls = [];
  let session = null;
  const reply = async ({ request }, forward) => {
    await forward();
    const { scope, action, ...input } = request;
    calls.push({ scope, action, ...input });
    switch (action) {
      case "list":
        return [
          { id: "sample-phone", name: "Sample Phone", platform: "ios", state: "Booted" },
          { platform: "android", unavailable: true },
        ];
      case "sessions":
        return session ? [session] : [];
      case "connect":
        session = {
          id: "device-session",
          platform: "ios",
          epoch: 1,
          owner: null,
          state: "connected",
          geometry: { width: 390, height: 844, revision: 3 },
          capabilities: {},
        };
        return session;
      case "takeBack":
        session = { ...session, owner: "human", epoch: session.epoch + 1 };
        return session;
      case "handoff":
        if (failHandoff) throw Error("Simulator handoff channel could not open");
        session = { ...session, owner: "agent", epoch: session.epoch + 1 };
        return { ...session, grant: "/synthetic/grant.json", client: "/synthetic/agent.mjs" };
      case "frame":
        return { src: frame };
      case "apps":
        return [{ id: "com.example.sample", name: "Sample App" }];
      case "appearance":
        return null;
      case "heartbeat":
        return null;
      case "disconnect":
        session = null;
        return null;
      default:
        return { delivery: "completed" };
    }
  };
  return {
    calls,
    reply,
    get session() {
      return session;
    },
  };
}

async function openSimulator(t, options) {
  const sim = device(options);
  const root = await mkdtemp(join(tmpdir(), "t2e-simulator-"));
  cleanup(t, () => rm(root, { recursive: true, force: true }));
  const ready = { installed: true, subscription: true };
  await writeFile(join(root, "fixture-models.json"), JSON.stringify(models));
  await writeFile(
    join(root, "fixture-engines.json"),
    JSON.stringify({ nodeFound: true, claude: ready, codex: ready, gemini: ready }),
  );
  const app = await openApp(t, {
    root,
    language: "ko",
    visible: true,
    sections: { organizations },
    commands: { simulator_control: sim.reply },
  });
  await app.backend.invoke("fixture_bundled_addons");
  await projectWith(app);
  const view = await app.restart();
  const w = view.doc.defaultView;
  Object.defineProperty(w, "crypto", { configurable: true, value: webcrypto });
  const drawn = [];
  w.createImageBitmap = async () => ({ width: 390, height: 844, close() {} });
  w.HTMLCanvasElement.prototype.getContext = function getContext() {
    return { drawImage: (image) => drawn.push(image.width) };
  };
  const h = ui(view);
  const chat = dom(view);
  await chat.openProjects();
  await chat.click("sample-app");
  await chat.send("Start");
  await chat.shows("Local runner response");
  const box = await chat.composer();
  chat.type(box, "/simulator");
  (
    await until(
      () =>
        chat
          .all('[role="option"]')
          .find((el) => el.querySelector("strong")?.textContent === "/simulator"),
      "/simulator option",
    )
  ).click();
  const panel = await view.find(
    () => h.activeBody()?.querySelector('section.simulator-panel[aria-label="시뮬레이터"]'),
    "simulator panel",
  );
  const trigger = await view.find(
    () => panel.querySelector('[role="combobox"][aria-label="기기"]'),
    "device select",
  );
  await view.find(() => panel.textContent.includes("android: 개발 환경 준비가 필요해요."), "list");
  h.key(trigger, "Enter");
  (
    await view.find(() => h.byText('[role="option"]', "iOS · Sample Phone"), "device option")
  ).click();
  await view.click("연결");
  await view.find(() => panel.textContent.includes("내가 조작 중"), "human control");
  return { app, view, h, panel, sim, drawn };
}
const since = (sim, from, action) => sim.calls.slice(from).filter((c) => c.action === action);

test("the simulator panel connects a chosen device, shows its screen, sends typed text and home to it, and hands control to the agent and back", async (t) => {
  const { view, h, panel, sim, drawn } = await openSimulator(t);
  const scope = sim.calls[0].scope;
  assert.ok(scope && sim.calls.every((c) => c.scope === scope), "one conversation scope");
  assert.deepEqual(
    sim.calls.filter((c) => ["connect", "takeBack"].includes(c.action)).map((c) => ({ ...c })),
    [
      { scope, action: "connect", platform: "ios", deviceId: "sample-phone" },
      { scope, action: "takeBack", id: "device-session", owner: "human", epoch: 1 },
    ],
  );
  await view.find(() => since(sim, 0, "frame").length && drawn.includes(390), "screen frame drawn");
  assert.deepEqual(
    { ...since(sim, 0, "frame")[0] },
    { scope, action: "frame", id: "device-session" },
  );
  assert.equal(panel.querySelector('canvas[aria-label="기기 화면"]').width, 390);

  let mark = sim.calls.length;
  const box = panel.querySelector('input[aria-label="기기에 입력할 글"]');
  h.type(box, "hello sample");
  await view.click("입력");
  await view.click("홈");
  await view.find(() => since(sim, mark, "home").length, "home sent");
  const [typed] = since(sim, mark, "text");
  assert.deepEqual(Object.keys(typed).sort(), [
    "action",
    "epoch",
    "geometryRevision",
    "id",
    "requestId",
    "scope",
    "text",
  ]);
  assert.equal(typed.text, "hello sample");
  assert.equal(typed.id, "device-session");
  assert.equal(typed.epoch, 2);
  assert.equal(typed.geometryRevision, 3);
  assert.equal(box.value, "");

  mark = sim.calls.length;
  await view.click("티투이에게 맡기기");
  await view.find(() => panel.textContent.includes("티투이가 조작 중"), "agent control");
  assert.deepEqual(
    since(sim, mark, "handoff").map((c) => ({ ...c })),
    [{ scope, action: "handoff", id: "device-session", owner: "agent", epoch: 2 }],
  );
  assert.match(panel.textContent, /대화에서 이 기기로 할 작업을 요청하세요/);
  assert.equal(panel.querySelector('input[aria-label="기기에 입력할 글"]').disabled, true);
  assert.equal(panel.querySelector('button[aria-label="홈"]').disabled, true);

  mark = sim.calls.length;
  await view.click("직접 조작");
  await view.find(() => panel.textContent.includes("내가 조작 중"), "human again");
  assert.deepEqual(
    since(sim, mark, "takeBack").map((c) => ({ ...c })),
    [{ scope, action: "takeBack", id: "device-session", owner: "human", epoch: 3 }],
  );
  assert.equal(panel.querySelector('input[aria-label="기기에 입력할 글"]').disabled, false);
});

test("when the agent channel cannot be prepared the handoff fails in plain words and the user keeps controlling the device", async (t) => {
  const { view, panel, sim } = await openSimulator(t, { failHandoff: true });
  const mark = sim.calls.length;
  await view.click("티투이에게 맡기기");
  const alert = await view.find(() => panel.querySelector('[role="alert"]'), "handoff error");
  assert.ok(alert.textContent.trim().length > 0);
  assert.doesNotMatch(alert.textContent, /Simulator handoff channel could not open/);
  assert.equal(since(sim, mark, "handoff").length, 1);
  assert.match(panel.textContent, /내가 조작 중/);
  assert.doesNotMatch(panel.textContent, /티투이가 조작 중/);
  const box = panel.querySelector('input[aria-label="기기에 입력할 글"]');
  assert.equal(box.disabled, false);
  assert.equal(sim.session.owner, "human");
});
