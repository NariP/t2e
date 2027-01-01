import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import test from "node:test";
import { connectCloudServer } from "./addon-helpers.mjs";
import { openApp } from "./app.mjs";
import { helpers } from "./bot-helpers.mjs";
import { waitFor } from "./dom-fixture.mjs";
import { cloudServer } from "./fixture-host.mjs";
import { waitScale } from "./wait-scale.mjs";

const org = "personal";
const LATER = Date.UTC(2100, 0, 1) / 1000;

async function server(t) {
  const worker = await cloudServer(t);
  const rpc = (input) => worker.run(["rpc"], JSON.stringify({ organization: org, ...input }));
  await waitFor(() => rpc({ kind: "describe" }).serviceRunning, "worker service starts", {
    interval: 100,
  });
  return { ...worker, rpc };
}

const until = (check, name) => waitFor(check, name, { interval: 100 });

function radio(view, group, name) {
  const root = [...view.doc.querySelectorAll('[role="radiogroup"]')].find(
    (el) => el.getAttribute("aria-label") === group,
  );
  return [...(root?.querySelectorAll('[role="radio"]') ?? [])].find(
    (el) => el.closest("label")?.textContent.trim() === name,
  );
}
function radioNames(view, group) {
  const root = [...view.doc.querySelectorAll('[role="radiogroup"]')].find(
    (el) => el.getAttribute("aria-label") === group,
  );
  return [...(root?.querySelectorAll('[role="radio"]') ?? [])].map((el) =>
    el.closest("label").textContent.trim(),
  );
}
async function choose(view, group, name) {
  const item = await view.find(() => {
    const el = radio(view, group, name);
    return el && !el.disabled ? el : null;
  }, `${group}: ${name}`);
  item.click();
  await view.find(() => item.getAttribute("aria-checked") === "true", `${group} = ${name}`);
}
function secure(view) {
  Object.defineProperty(view.doc.defaultView, "crypto", { configurable: true, value: webcrypto });
  return view;
}
const CLOUD = "클라우드 서버 · Fixture Linux";
const locationGroups = ["실행할 위치", "상시 애드온 위치", "결과를 볼 위치"];
function noLocationUi(view, where, root = view.doc.body) {
  const shown = [...root.querySelectorAll('[role="radiogroup"]')]
    .map((el) => el.getAttribute("aria-label"))
    .filter((label) => locationGroups.includes(label));
  assert.deepEqual(shown, [], `${where}: no location picker`);
  const text = root.textContent;
  for (const word of ["실행 위치", "이 Mac", "클라우드 서버", "Fixture Linux"])
    assert.ok(!text.includes(word), `${where}: no "${word}"`);
}
async function routine(view, text, at) {
  await choose(view, "동작", "일지 기록");
  await view.field("기록", text);
  await view.field("시작 시각", localDateTime(at));
  await view.field("반복 간격(분)", "60");
}
const saved = (view, text) =>
  view.find(
    () => [...view.doc.querySelectorAll("output")].some((o) => o.textContent === text),
    text,
  );
const checked = (view, group) =>
  [...view.doc.querySelectorAll('[role="radiogroup"]')]
    .find((el) => el.getAttribute("aria-label") === group)
    ?.querySelector('[role="radio"][aria-checked="true"]')
    ?.closest("label")
    .textContent.trim();
async function results(view, place) {
  view.doc.defaultView.location.hash = "routines";
  await choose(view, "결과를 볼 위치", place);
  await view.click("결과 새로고침");
  return view.find(() => {
    const list = view.doc.querySelector('[aria-label="처리 결과"]');
    return list && [...list.querySelectorAll("li")].map((li) => li.textContent.split(" · ").pop());
  }, `${place} results`);
}
function localDateTime(seconds) {
  const d = new Date(seconds * 1000);
  const two = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}T${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
}

test("on a fresh profile without a cloud server no location choice appears in the composer, routines or add-on enabling and everything is kept on this Mac", async (t) => {
  const worker = await server(t);
  const app = await openApp(t, {
    root: worker.root,
    language: "ko",
    env: { T2E_FIXTURE_WORKER_BIN: worker.binary },
  });
  await app.backend.invoke("artifact_library", {
    request: {
      op: "install",
      origin: "local:mac-events",
      context: null,
      bundle: {
        manifest: {
          schemaVersion: 1,
          packageId: "7a1d3c64-0b2e-4f59-8c17-2e5b9d0a4f38",
          name: "Mac events",
          version: "1.0.0",
          kind: "addon",
          panels: [],
          headers: [],
          scripts: ["scripts/main.json"],
        },
        files: {
          "scripts/main.json": { type: "journalEvent", topic: "release", prefix: "Received " },
        },
      },
    },
  });
  await helpers(app).project("project", org);
  const view = secure(await app.restart());
  view.doc.defaultView.location.hash = "projects";
  await view.click("project");
  await view.find(
    () => view.doc.querySelector('textarea[aria-label="프로젝트 작업 요청"]'),
    "composer",
  );
  noLocationUi(view, "composer");
  view.doc.defaultView.location.hash = "routines";
  await view.button("Mac events 켜기");
  noLocationUi(view, "routines");
  await view.click("Mac events 켜기");
  await view.button("Mac events 끄기");
  await routine(view, "Kept here", LATER);
  await view.click("루틴 저장");
  await saved(view, "저장했어요");
  noLocationUi(view, "routines after saving");
  await view.click("루틴 추가");
  const dialog = await view.find(() => view.doc.querySelector(".routine-dialog"), "agent routine");
  noLocationUi(view, "agent routine", dialog);
  const mac = await app.backend.invoke("jobs_control", {
    action: {
      kind: "worker",
      request: {
        kind: "run",
        organization: org,
        location: "mac",
        input: { kind: "state", organization: org },
      },
    },
  });
  assert.equal(mac.jobs.length, 1, "the routine is kept on this Mac");
  assert.deepEqual(
    mac.addons.map((a) => a.enabled),
    [true],
  );
  const untouched = worker.rpc({ kind: "state" });
  assert.deepEqual([untouched.results, untouched.jobs, untouched.addons ?? []], [[], [], []]);
});

test("a routine and an always-on add-on placed on the cloud server run while the Mac app is closed and both results show after reopening, and only kinds the cloud server can run offer it", async (t) => {
  const worker = await server(t);
  const app = await openApp(t, {
    root: worker.root,
    language: "ko",
    env: { T2E_FIXTURE_WORKER_BIN: worker.binary },
  });
  const addon = await app.backend.invoke("artifact_library", {
    request: {
      op: "install",
      origin: "local:server-events",
      context: null,
      bundle: {
        manifest: {
          schemaVersion: 1,
          packageId: "4f7c0a52-2c11-4d6e-9a43-6f0d3c1b5e21",
          name: "Server events",
          version: "1.0.0",
          kind: "addon",
          panels: [],
          headers: [],
          scripts: ["scripts/main.json"],
        },
        files: {
          "scripts/main.json": { type: "journalEvent", topic: "release", prefix: "Received " },
        },
      },
    },
  });
  await helpers(app).project("project", org);
  let view = secure(await app.restart());
  view.doc.defaultView.location.hash = "routines";
  await view.button("Server events 켜기");
  noLocationUi(view, "routines before connecting");
  await connectCloudServer(view);
  view.doc.defaultView.location.hash = "routines";
  await choose(view, "상시 애드온 위치", CLOUD);
  assert.deepEqual(radioNames(view, "상시 애드온 위치"), ["이 Mac", CLOUD]);
  await view.click("Server events 켜기");
  await view.button("Server events 끄기");
  assert.deepEqual(
    worker.rpc({ kind: "state" }).addons.map((a) => [a.id, a.enabled]),
    [[addon.id, true]],
  );
  await choose(view, "동작", "현재 브라우저 사이트 조회");
  await view.find(() => !radioNames(view, "실행할 위치").length, "browser kind stays on the Mac");
  await choose(view, "동작", "GitHub 계정 확인");
  await view.find(
    () =>
      view.doc.body.textContent.includes(
        "클라우드 서버에서 GitHub 계정을 연결한 뒤 결과를 새로고침하세요.",
      ),
    "cloud server account required",
  );
  assert.deepEqual(radioNames(view, "실행할 위치"), []);
  const at = Math.ceil(Date.now() / 1000) + 2 * waitScale;
  await routine(view, "Nightly report", at);
  assert.deepEqual(radioNames(view, "실행할 위치"), ["이 Mac", CLOUD]);
  assert.equal(checked(view, "실행할 위치"), "이 Mac");
  await choose(view, "실행할 위치", CLOUD);
  await view.click("루틴 저장");
  await saved(view, `${CLOUD}에 저장했어요`);
  assert.deepEqual(
    worker.rpc({ kind: "state" }).jobs.map((j) => j.due),
    [at],
  );
  await view.click("루틴 추가");
  const dialog = await view.find(() => view.doc.querySelector(".routine-dialog"), "agent routine");
  noLocationUi(view, "agent routine with a cloud server", dialog);
  view.close();
  await app.backend.close();
  assert.ok(
    !worker.rpc({ kind: "state" }).results.some((r) => r.value === "Nightly report"),
    "the Mac app closed before the routine ran",
  );
  const event = {
    kind: "addon",
    request: { op: "event", addon: addon.id, id: "release-7", topic: "release", text: "draft 7" },
  };
  assert.equal(worker.rpc(event).replayed, false);
  assert.equal(worker.rpc(event).replayed, true);
  const done = await until(() => {
    const rows = worker.rpc({ kind: "state" }).results;
    return rows.some((r) => r.value === "Nightly report") && rows;
  }, "routine on the cloud server");
  assert.ok(done.find((r) => r.value === "Nightly report").at >= at);
  assert.deepEqual(done.map((r) => r.value).sort(), ["Nightly report", "Received draft 7"]);
  view = secure(await app.restart());
  assert.deepEqual((await results(view, CLOUD)).sort(), ["Nightly report", "Received draft 7"]);
  assert.deepEqual(await results(view, "이 Mac"), []);
  await choose(view, "상시 애드온 위치", CLOUD);
  await view.button("Server events 끄기");
  worker.run(["connect-github", org], "server_fixture_token");
  await results(view, CLOUD);
  await choose(view, "동작", "GitHub 계정 확인");
  await view.find(() => radio(view, "실행할 위치", CLOUD), "cloud server account");
  assert.deepEqual(radioNames(view, "실행할 위치"), [CLOUD]);
});
