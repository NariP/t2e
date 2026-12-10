import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { webcrypto } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openApp } from "./app.mjs";
import { buildWorkerBinary } from "./fixture-host.mjs";

const org = "personal";
const pause = (ms) => new Promise((done) => setTimeout(done, ms));

async function server(t) {
  const root = await mkdtemp(join(tmpdir(), "t2e-locations-"));
  const binary = buildWorkerBinary();
  assert.ok(binary, "worker binary");
  const data = join(root, "server");
  await mkdir(data, { recursive: true });
  const service = spawn(binary, ["serve"], { env: { T2E_WORKER_ROOT: data }, stdio: "ignore" });
  const stopped = new Promise((done) => service.once("close", done));
  t.after(async () => {
    service.kill("SIGCONT");
    service.kill();
    await stopped;
    await rm(root, { recursive: true, force: true });
  });
  const run = (args, input = "") => {
    const out = spawnSync(binary, args, {
      env: { T2E_WORKER_ROOT: data },
      input,
      encoding: "utf8",
    });
    const reply = JSON.parse(out.stdout);
    if (!reply.ok) throw Error(reply.error);
    return reply.value;
  };
  const rpc = (input) => run(["rpc"], JSON.stringify({ organization: org, ...input }));
  for (let i = 0; !rpc({ kind: "describe" }).serviceRunning; i++) {
    assert.ok(i < 100, "worker service starts");
    await pause(100);
  }
  return {
    root,
    binary,
    rpc,
    run,
    pause: () => service.kill("SIGSTOP"),
    resume: () => service.kill("SIGCONT"),
  };
}

async function until(check, name) {
  for (let i = 0; i < 150; i++) {
    const value = await check();
    if (value) return value;
    await pause(100);
  }
  throw Error(`Timed out waiting for ${name}`);
}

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
async function connectServer(view) {
  view.doc.defaultView.location.hash = "routines";
  await type(view, "서버 이름", "Fixture Linux");
  await type(view, "SSH 호스트 별칭", "fixture-worker");
  await view.click("서버 연결");
  await view.find(() => radio(view, "실행할 위치", "Fixture Linux"), "connected server");
}
async function compose(view, text) {
  const box = await view.find(
    () => view.doc.querySelector('textarea[aria-label="프로젝트 작업 요청"]'),
    "composer",
  );
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(box), "value").set;
  setter.call(box, text);
  box.dispatchEvent(new view.doc.defaultView.Event("input", { bubbles: true }));
  await view.click("이어서 실행");
}
const receipt = (view, place) =>
  view.find(() => {
    const out = [...view.doc.querySelectorAll("output")].find((el) =>
      el.textContent.startsWith(`${place}에서 접수했어요 · 작업 ID `),
    );
    return out?.textContent.split("작업 ID ")[1];
  }, `receipt from ${place}`);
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

async function type(view, label, value) {
  const control = await view.find(
    () =>
      [...view.doc.querySelectorAll("label")]
        .find((el) => el.firstChild?.textContent.trim() === label)
        ?.querySelector("input, textarea"),
    label,
  );
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(control), "value").set;
  setter.call(control, value);
  control.dispatchEvent(new view.doc.defaultView.Event("input", { bubbles: true }));
}

test("a project bot's task sent to the user's server runs there after the Mac app closes, the next task without a location runs on the Mac, and browser tasks offer only the Mac", async (t) => {
  const worker = await server(t);
  const app = await openApp(t, {
    root: worker.root,
    language: "ko",
    env: { T2E_FIXTURE_WORKER_BIN: worker.binary },
  });
  const act = (request) => app.backend.invoke("workspace_mutate", { request });
  const folder = join(worker.root, "project");
  await mkdir(folder);
  const { id: project } = await act({ kind: "connectProject", org, path: folder });
  const { id: bot } = await act({ kind: "newBot", name: "Release bot", org });
  const { sessionId: chat } = await app.backend.invoke("today_control", {
    organization: org,
    action: { kind: "bot", operation: { kind: "openChat", bot } },
  });
  const handed = await app.backend.invoke("fixture_bot_turn", {
    turn: { id: chat, text: "Prepare the release notes", request: "turn-1" },
    reply: "Handed to the project.",
    tools: [
      {
        action: "bot_run",
        args: {
          requestId: "job-1",
          projectId: project,
          title: "Release prep",
          prompt: "Release prep",
        },
      },
    ],
  });
  assert.equal(handed.tools[0].error, undefined);
  assert.ok(handed.tools[0].sessionId, "the bot handed one task to the project");
  let view = secure(await app.restart());
  await connectServer(view);
  view.doc.defaultView.location.hash = "projects";
  await view.click("Release prep");
  await view.click("작업 위치");
  await view.find(
    () => view.doc.querySelector(".task-location")?.textContent.includes("기본 위치 · 이 Mac"),
    "default location",
  );
  await choose(view, "작업 종류", "일지 기록");
  await view.find(() => radio(view, "이 작업의 실행 위치", "Fixture Linux"), "server option");
  assert.deepEqual(radioNames(view, "이 작업의 실행 위치"), ["이 Mac", "Fixture Linux"]);
  await choose(view, "작업 종류", "현재 브라우저 사이트 조회");
  await view.find(() => radio(view, "이 작업의 실행 위치", "이 Mac"), "browser option");
  assert.deepEqual(radioNames(view, "이 작업의 실행 위치"), ["이 Mac"]);
  await choose(view, "작업 종류", "GitHub 계정 확인");
  await view.find(
    () => view.doc.body.textContent.includes("이 작업을 수행할 서버에 GitHub 계정을 연결하세요."),
    "server account required",
  );
  assert.deepEqual(radioNames(view, "이 작업의 실행 위치"), []);
  assert.equal(
    view.doc.querySelector('button[aria-label="이어서 실행"]').disabled,
    true,
    "a task with no capable location cannot be sent",
  );
  await choose(view, "작업 종류", "일지 기록");
  await choose(view, "이 작업의 실행 위치", "Fixture Linux");
  worker.pause();
  await compose(view, "Server job");
  const remote = await receipt(view, "Fixture Linux");
  assert.equal(checked(view, "이 작업의 실행 위치"), "이 Mac");
  await compose(view, "Mac job");
  const local = await receipt(view, "이 Mac");
  assert.notEqual(local, remote);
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
  assert.deepEqual(
    mac.results.map((r) => [r.id, r.value]),
    [[local, "Mac job"]],
  );
  assert.deepEqual(worker.rpc({ kind: "state" }).results, []);
  view.close();
  await app.backend.close();
  worker.resume();
  await until(() => worker.rpc({ kind: "state" }).results.length, "server processing");
  assert.deepEqual(
    worker.rpc({ kind: "state" }).results.map((r) => [r.id, r.value, r.ok]),
    [[remote, "Server job", true]],
  );
  view = secure(await app.restart());
  assert.deepEqual(await results(view, "Fixture Linux"), ["Server job"]);
  assert.deepEqual(await results(view, "이 Mac"), ["Mac job"]);
  worker.run(["connect-github", org], "server_fixture_token");
  await results(view, "Fixture Linux");
  view.doc.defaultView.location.hash = "projects";
  await view.click("Release prep");
  await view.click("작업 위치");
  await choose(view, "작업 종류", "GitHub 계정 확인");
  await view.find(() => radio(view, "이 작업의 실행 위치", "Fixture Linux"), "server account");
  assert.deepEqual(radioNames(view, "이 작업의 실행 위치"), ["Fixture Linux"]);
  assert.ok(
    !view.doc.body.textContent.includes("이 작업을 수행할 서버에 GitHub 계정을 연결하세요."),
  );
});

test("a routine and an always-on add-on placed on the server run while the Mac app is closed and both results show after reopening", async (t) => {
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
  let view = secure(app.view);
  await connectServer(view);
  await choose(view, "상시 애드온 위치", "Fixture Linux");
  await view.click("Server events 켜기");
  await view.button("Server events 끄기");
  assert.deepEqual(
    worker.rpc({ kind: "state" }).addons.map((a) => [a.id, a.enabled]),
    [[addon.id, true]],
  );
  await choose(view, "실행 종류", "예약 루틴");
  await type(view, "기록", "Nightly report");
  const at = Math.ceil(Date.now() / 1000) + 6;
  await type(view, "시작 시각", localDateTime(at));
  await type(view, "반복 간격(분)", "60");
  await choose(view, "실행할 위치", "Fixture Linux");
  await view.click("보내기");
  await view.find(
    () =>
      [...view.doc.querySelectorAll("output")].some(
        (o) => o.textContent === "Fixture Linux에서 접수했어요",
      ),
    "routine receipt",
  );
  assert.deepEqual(
    worker.rpc({ kind: "state" }).jobs.map((j) => j.due),
    [at],
  );
  view.close();
  await app.backend.close();
  assert.ok(Date.now() / 1000 < at, "the Mac app closed before the scheduled time");
  const event = {
    kind: "addon",
    request: { op: "event", addon: addon.id, id: "release-7", topic: "release", text: "draft 7" },
  };
  assert.equal(worker.rpc(event).replayed, false);
  assert.equal(worker.rpc(event).replayed, true);
  const done = await until(() => {
    const rows = worker.rpc({ kind: "state" }).results;
    return rows.some((r) => r.value === "Nightly report") && rows;
  }, "routine on the server");
  assert.ok(done.find((r) => r.value === "Nightly report").at >= at);
  assert.deepEqual(done.map((r) => r.value).sort(), ["Nightly report", "Received draft 7"]);
  view = secure(await app.restart());
  assert.deepEqual((await results(view, "Fixture Linux")).sort(), [
    "Nightly report",
    "Received draft 7",
  ]);
  assert.deepEqual(await results(view, "이 Mac"), []);
  await choose(view, "상시 애드온 위치", "Fixture Linux");
  await view.button("Server events 끄기");
});
