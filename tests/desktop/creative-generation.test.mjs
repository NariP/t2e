import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { installDirect, pause, seedConversation, ui } from "./addon-helpers.mjs";
import { openApp } from "./app.mjs";

const slide = await readFile("tests/creative/fixtures/slide.png");
const pixel = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  "base64",
);
const clip = await readFile("tests/creative/fixtures/clip.mp4");
const tune = await readFile("tests/creative/fixtures/audio.wav");
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const account = (id, service, label) => ({
  id,
  label,
  owner: "personal",
  scope: ["personal"],
  service,
  kind: "api-key",
  connectionKind: "api-key",
  secretRef: id.replace("0000-4000", "1111-4000"),
  needsReconnect: false,
});
const organizations = {
  organizations: [{ id: "personal", name: "Personal", color: "#487b69" }],
  current: "personal",
  accounts: [
    account("a1b2c3d4-0000-4000-8000-000000000001", "minimax", "Studio key"),
    account("a1b2c3d4-0000-4000-8000-000000000002", "mureka", "Music key"),
  ],
  defaults: [],
  connectorBindings: [],
};

async function ledger(app) {
  const text = await readFile(join(app.root, "fixture-generation-calls.jsonl"), "utf8").catch(
    () => "",
  );
  return text
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

async function studio(t) {
  const generation = (packageId, name, baseUrl, paths) => ({
    schemaVersion: 1,
    packageId,
    name,
    version: "1.0.0",
    kind: "connector",
    provider: "generation",
    baseUrl,
    requiresAuth: true,
    actions: Object.entries(paths).map(([id, path]) => ({
      id,
      path,
      title: id,
      operation: ["health", "status"].includes(id) ? "read" : "create",
    })),
  });
  const packages = [
    generation(
      "331538c9-2bb7-5a5f-9ed3-2451ed702b82",
      "MiniMax image and video",
      "https://api.minimax.io",
      {
        image: "/v1/image_generation",
        video: "/v2/video_generation",
        status: "/v2/query/video_generation",
        health: "/v1/models",
      },
    ),
    generation("adf954f0-d67e-55db-b81c-e6b3b78ea021", "Mureka music", "https://api.mureka.ai", {
      music: "/v1/song/easy-generate",
      status: "/v1/song/query",
      health: "/v1/account/billing",
    }),
  ];
  const reviewed = [];
  const commands = {
    artifact_market: ({ request }, forward) => {
      if (request.op === "recommended")
        return {
          name: "Test packages",
          packages: [...packages, { packageId: "other", name: "Unrelated" }],
        };
      if (request.op !== "reviewed") return forward();
      const manifest = packages.find((m) => m.packageId === request.packageId);
      assert.ok(manifest);
      reviewed.push(manifest.packageId);
      return {
        origin: "git:https://example.invalid/registry",
        commit: "a".repeat(40),
        bundle: { manifest, files: {} },
      };
    },
  };
  const app = await openApp(t, { language: "ko", sections: { organizations }, commands });
  for (const a of organizations.accounts)
    await app.backend.invoke("store_key", { id: a.secretRef, value: `synthetic-${a.service}` });
  const { id: thread } = await seedConversation(app, {
    title: "Poster drafts",
    text: "Collect references",
    answer: "Ready",
  });
  const upload = await app.backend.invoke("media_begin", { thread, name: "reference.png" });
  await app.backend.invoke("media_append", { id: upload, offset: 0, bytes: [...pixel] });
  const reference = await app.backend.invoke("media_finish", { id: upload, size: pixel.length });
  const studioFile = (path) =>
    readFile(join("addons/creative-studio", path), "utf8").then(JSON.parse);
  await installDirect(
    app,
    {
      manifest: await studioFile("artifact.json"),
      files: { "panels/materials.json": await studioFile("panels/materials.json") },
    },
    "local:/synthetic/creative-studio",
  );
  const view = await app.restart();
  view.doc.documentElement.lang = "ko";
  const h = ui(view);
  const all = (selector, root = view.doc) => [...root.querySelectorAll(selector)];
  const choose = async (label, option) => {
    const trigger = await view.find(
      () =>
        all(`[role="combobox"][aria-label="${label}"]`).find(
          (el) => !el.hasAttribute("data-disabled"),
        ),
      `${label} select`,
    );
    h.key(trigger, "Enter");
    const item = await view.find(() => h.byText('[role="option"]', option), `${option} option`);
    item.click();
    await view.find(() => trigger.textContent.includes(option), `${option} chosen`);
  };
  const typeInto = async (label, value) => {
    const control = await view.find(
      () =>
        all("label")
          .find((el) => el.firstChild?.textContent.trim() === label)
          ?.querySelector("input,textarea"),
      label,
    );
    h.type(control, value);
  };
  await view.click("오늘");
  const composer = await view.find(
    () => view.doc.querySelector('textarea[aria-label="T2E에게 요청"]'),
    "composer",
  );
  h.type(composer, "/create");
  await view.click("요청 보내기");
  await view.find(() => h.tabs().includes("생성 요청"), "creative panel");
  for (const pkg of packages) await view.click(`${pkg.name} 추가`);
  await view.find(
    () => reviewed.length === packages.length && !h.byText("button", "Mureka music 추가"),
    "recommendations installed",
  );
  assert.deepEqual(
    reviewed,
    packages.map((pkg) => pkg.packageId),
  );
  assert.ok(!h.byText("button", "Unrelated 추가"));
  await view.find(() => all('[role="combobox"][aria-label="생성 서비스"]').length, "services");
  return { app, view, h, thread, reference, choose, typeInto, all };
}

async function bind(s, service, name) {
  await s.choose("생성 서비스", name);
  await s.view.click("커넥터 자격 설정");
  await s.choose("이 주소에 사용할 서비스", service);
  await s.view.click("자격 연결 저장");
  await s.view.find(() => !s.h.byText("button", "자격 연결 저장"), "binding saved");
}

async function approve(s) {
  await s.view.click("생성 요청 검토");
  const review = await s.view.find(
    () => s.view.doc.querySelector('[aria-label="생성 검토"]'),
    "generation review",
  );
  const before = await ledger(s.app);
  assert.equal(
    before.filter((r) => r.method === "POST").length,
    0,
    "nothing is sent before approval",
  );
  const text = review.textContent;
  await s.view.click("생성 승인");
  await s.view.find(() => !s.view.doc.querySelector('[aria-label="생성 검토"]'), "approved");
  return text;
}

async function tick(s, until) {
  for (let i = 0; i < 20; i++) {
    await s.app.backend.invoke("fixture_creative_tick", {
      now: Math.floor(Date.now() / 1000) + 60 * i,
    });
    const media = await s.app.backend.invoke("media_list", { thread: s.thread });
    if (until(media)) {
      s.view.emit("t2e:jobs");
      return media;
    }
    await pause(20);
  }
  throw Error("Generation did not finish");
}

test("an image request with a saved MiniMax key and a reference file is reviewed, sent once after approval, and the result is copied into the conversation and the studio list", async (t) => {
  const s = await studio(t);
  await bind(s, "minimax", "MiniMax image and video");
  await s.view.click("생성 연결 확인");
  await s.view.find(
    () => s.all("output").some((o) => o.textContent === "확인됨 · Studio key"),
    "verified connection",
  );
  assert.deepEqual(
    (await ledger(s.app)).map((r) => [r.method, r.path, r.account]),
    [["GET", "/v1/models", organizations.accounts[0].secretRef]],
  );
  await s.choose("생성 유형", "image");
  await s.typeInto("생성 프롬프트", "A calm harbor at dawn");
  await s.choose("화면 비율", "16:9");
  const box = await s.view.find(
    () => s.all("label").find((el) => el.textContent.includes("참조 · reference.png")),
    "reference checkbox",
  );
  box.querySelector('button,input[type="checkbox"]').click();
  await pause(0);
  const review = await approve(s);
  assert.match(review, /MiniMax image and video · Studio key · image-01/);
  assert.match(review, /A calm harbor at dawn/);
  assert.match(review, /image · 16:9/);
  assert.match(review, /전송할 참조 파일 · reference\.png/);
  const queued = await s.app.backend.invoke("creative_action", {
    request: { op: "history", organization: "personal" },
  });
  assert.equal(queued.length, 1);
  assert.equal(queued[0].prompt, "A calm harbor at dawn");
  const media = await tick(s, (rows) => rows.length === 2);
  const sent = (await ledger(s.app)).filter((r) => r.method === "POST");
  assert.equal(sent.length, 1, "one submission");
  assert.equal(sent[0].path, "/v1/image_generation");
  assert.equal(sent[0].account, organizations.accounts[0].secretRef);
  assert.equal(sent[0].body.prompt, "A calm harbor at dawn");
  assert.equal(sent[0].body.aspect_ratio, "16:9");
  assert.ok(
    JSON.stringify(sent[0].body.subject_reference).includes(
      `data:image/png;base64,${pixel.toString("base64")}`,
    ),
    "reference bytes are uploaded",
  );
  const result = media.find((m) => m.digest !== s.reference.digest);
  assert.ok(result, "generated file saved to the conversation");
  assert.equal(result.digest, sha(slide));
  assert.equal(result.bytes, slide.length);
  await s.view.find(
    () =>
      s
        .all("li")
        .some((li) => li.textContent.includes(result.name) && li.textContent.includes("생성 결과")),
    "generated item in the studio",
  );
  await s.view.find(
    () => s.all("li p").some((p) => p.textContent.startsWith("A calm harbor at dawn · done")),
    "queue shows done",
  );
});

test("video options and a music request reach their providers and both results are kept locally", async (t) => {
  const s = await studio(t);
  await bind(s, "minimax", "MiniMax image and video");
  await s.choose("생성 유형", "video");
  await s.typeInto("생성 프롬프트", "Waves rolling in");
  await s.typeInto("영상 길이(초)", "10");
  await s.choose("해상도", "2K");
  const review = await approve(s);
  assert.match(review, /video · 1:1 · 10s · 2K/);
  await bind(s, "mureka", "Mureka music");
  await s.choose("생성 유형", "audio");
  await s.typeInto("생성 프롬프트", "Soft piano loop");
  assert.ok(!s.h.byText("button", "화면 비율"));
  await approve(s);
  const media = await tick(s, (rows) => rows.length === 3);
  const posts = (await ledger(s.app)).filter((r) => r.method === "POST");
  assert.deepEqual(posts.map((r) => r.path).sort(), [
    "/v1/song/easy-generate",
    "/v2/video_generation",
  ]);
  const video = posts.find((r) => r.path === "/v2/video_generation");
  assert.equal(video.body.model, "MiniMax-H3");
  assert.deepEqual(video.body.content, [{ type: "text", text: "Waves rolling in" }]);
  assert.equal(video.body.ratio, "1:1");
  assert.equal(video.body.duration, 10);
  assert.equal(video.body.resolution, "2K");
  assert.equal(video.account, organizations.accounts[0].secretRef);
  assert.equal(
    posts.find((r) => r.path === "/v1/song/easy-generate").account,
    organizations.accounts[1].secretRef,
  );
  const saved = media.filter((m) => m.digest !== s.reference.digest).map((m) => m.digest);
  assert.deepEqual(saved.sort(), [sha(clip), sha(tune)].sort());
});

test("an engine registered on the user's own server appears with its own choices and needs no key", async (t) => {
  const s = await studio(t);
  const { workflow } = JSON.parse(
    await readFile("src-tauri/declarations/generation-examples.json", "utf8"),
  );
  await s.app.backend.invoke("artifact_library", {
    request: {
      op: "install",
      origin: "local:engine",
      context: { organization: "personal" },
      bundle: { manifest: workflow, files: {} },
    },
  });
  s.view.emit("t2e:jobs");
  await pause(50);
  await s.choose("생성 서비스", workflow.name);
  await s.view.find(() => !s.h.byText("button", "커넥터 자격 설정"), "no key is asked");
  await s.typeInto("생성 프롬프트", "A quiet lake");
  assert.ok(!s.all("label").some((el) => el.textContent.startsWith("영상 길이")));
  assert.ok(!s.all("label").some((el) => el.textContent.startsWith("참조")));
  const review = await approve(s);
  assert.match(review, /^생성 요청 검토/);
  assert.match(review, /My workflow server · saved-workflow/);
});
