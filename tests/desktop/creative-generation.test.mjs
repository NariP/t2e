import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { act, conversationApp, dom, projectWith, until } from "./conversation-helpers.mjs";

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
  const app = await conversationApp(t, { organizations });
  const { id: project } = await projectWith(app);
  const engines = [];
  for (const manifest of packages) {
    const item = await app.backend.invoke("artifact_library", {
      request: {
        op: "install",
        context: { organization: "personal" },
        origin: "local:synthetic",
        bundle: { manifest, files: {} },
      },
    });
    engines.push(item.id);
  }
  for (const a of organizations.accounts)
    await app.backend.invoke("store_key", { id: a.secretRef, value: `synthetic-${a.service}` });
  const { id: thread } = await act(app, {
    kind: "newThread",
    space: project,
    title: "Poster drafts",
  });
  await act(app, {
    kind: "localExchange",
    id: thread,
    text: "Collect references",
    answer: "Ready",
  });
  const upload = await app.backend.invoke("media_begin", { thread, name: "reference.png" });
  await app.backend.invoke("media_append", { id: upload, offset: 0, bytes: [...pixel] });
  const reference = await app.backend.invoke("media_finish", { id: upload, size: pixel.length });
  const { id: second } = await act(app, {
    kind: "newThread",
    space: project,
    title: "Second conversation",
  });
  await act(app, { kind: "localExchange", id: second, text: "Hello", answer: "Ready" });
  await writeFile(
    join(app.root, "fixture-runner-tools.json"),
    JSON.stringify({
      "first image": [
        {
          action: "generate",
          args: {
            connector: engines[0],
            kind: "image",
            prompt: "A calm harbor at dawn",
            ratio: "16:9",
            references: [{ digest: reference.digest, name: reference.name }],
          },
        },
      ],
      "next image": [
        {
          action: "generate",
          args: { connector: engines[0], kind: "image", prompt: "Second picture" },
        },
      ],
      "short video": [
        {
          action: "generate",
          args: {
            connector: engines[0],
            kind: "video",
            prompt: "Waves rolling in",
            duration: 10,
            resolution: "2K",
          },
        },
      ],
      song: [
        {
          action: "generate",
          args: { connector: engines[1], kind: "audio", prompt: "Soft piano loop" },
        },
      ],
    }),
  );
  const view = await app.restart();
  view.doc.documentElement.lang = "ko";
  const h = dom(view);
  h.w.URL.createObjectURL = () => "blob:fixture";
  h.w.URL.revokeObjectURL = () => {};
  await h.openProjects();
  await h.click("sample-app");
  await h.openSession("Poster drafts");
  const submit = async (text, service) => {
    const n = h.all(".confirm-card").length;
    await h.send(text);
    const card = await until(
      () =>
        h.all(".confirm-card")[n]?.querySelector(".confirm-card-buttons")?.closest(".confirm-card"),
      text,
    );
    const button = () => h.all("button", card).find((b) => b.textContent.trim() === "생성");
    if (service) {
      assert.ok(button().disabled);
      await view.click("커넥터 자격 설정");
      await h.choose("이 주소에 사용할 서비스", service);
      await view.click("자격 연결 저장");
    }
    await until(() => button() && !button().disabled, "key ready");
    button().click();
    await until(() => card.textContent.includes("대기열"), "confirmed");
    return card.textContent;
  };
  return { app, view, h, thread, reference, submit, second };
}

async function tick(s, until) {
  const waiting = await s.app.backend.invoke("creative_action", {
    request: { op: "status", org: "personal" },
  });
  assert.ok(waiting.length > 0, "a generation is waiting");
  const queued = Math.max(...waiting.map((job) => job.created));
  for (let i = 0; i < 20; i++) {
    await s.app.backend.invoke("fixture_creative_tick", { now: queued + 60 * i });
    const media = await s.app.backend.invoke("media_list", { thread: s.thread });
    if (until(media)) {
      s.view.emit("t2e:jobs");
      return media;
    }
  }
  throw Error("Generation did not finish");
}

test("a file attached in the shared Today conversation is in its results and under every organization, not under one", async (t) => {
  const app = await conversationApp(t, {
    organizations: {
      organizations: [
        { id: "personal", name: "Personal", color: "#487b69" },
        { id: "studio", name: "Studio", color: "#7b4869" },
      ],
      current: "personal",
      accounts: [],
      defaults: [],
    },
  });
  const { id: thread } = await act(app, { kind: "newThread", space: "today", title: "Shared day" });
  await act(app, { kind: "localExchange", id: thread, text: "Keep this picture", answer: "Kept" });
  const upload = await app.backend.invoke("media_begin", { thread, name: "today-note.png" });
  await app.backend.invoke("media_append", { id: upload, offset: 0, bytes: [...pixel] });
  await app.backend.invoke("media_finish", { id: upload, size: pixel.length });
  const view = await app.restart();
  const h = dom(view);
  h.w.URL.createObjectURL = () => "blob:fixture";
  h.w.URL.revokeObjectURL = () => {};
  await view.click("오늘");
  await view.click("추가 메뉴");
  const menu = await until(() => view.doc.querySelector(".composer-tools-popover"), "menu");
  h.all("button", menu)
    .find((b) => b.textContent.trim() === "생성 현황")
    .click();
  const panel = await until(() => view.doc.querySelector(".generation-panel"), "panel");
  const scope = (name) => h.all("button", panel).find((b) => b.textContent.trim().startsWith(name));
  const listed = () =>
    h.all("li > button", panel).some((b) => b.textContent.trim() === "today-note.png");
  const asked = () =>
    app.backend.calls
      .filter((c) => c.command === "creative_index")
      .map((c) => `${c.args.organization}:${c.args.thread ?? ""}`);
  await until(listed, "attached file in this chat");
  assert.equal(scope("이 대화").getAttribute("aria-pressed"), "true");
  assert.ok(asked().includes(`all:${thread}`) && asked().includes(`studio:${thread}`));
  scope("모든 대화").click();
  await until(() => asked().includes("all:") && listed(), "attached file across all chats");
  const before = asked().filter((scope) => scope === "all:").length;
  await h.choose("소재 조직", "Personal");
  await until(() => !listed(), "not listed under one organization");
  assert.equal(asked().filter((scope) => scope === "all:").length, before);
  await h.choose("소재 조직", "모든 조직");
  await until(listed, "listed again under every organization");
});

test("a new conversation selects a key, queues once and shows progress across conversations until results arrive", async (t) => {
  const s = await studio(t);
  const { h, view } = s;
  const review = await s.submit("first image", "minimax");
  assert.match(review, /A calm harbor at dawn/);
  assert.deepEqual(await ledger(s.app), []);
  const trigger = () =>
    view.doc.querySelector('.desk-pane.focused button[aria-label="제작, 대기 1"]');
  await until(trigger, "first production badge");
  assert.equal(trigger().querySelector(".count-badge").textContent, "1");
  assert.ok(!view.doc.querySelector(".generation-panel"));
  assert.ok(!s.app.backend.calls.some((c) => c.command === "creative_index"));
  await h.openSession("Second conversation");
  await until(() => !trigger(), "newly focused conversation has no jobs");
  await s.submit("next image");
  (await until(trigger, "second production badge")).click();
  await view.click("전체 보기");
  const panel = await until(() => view.doc.querySelector(".generation-panel"), "panel");
  await until(() => panel.textContent.includes("Second picture"), "this conversation");
  assert.ok(!panel.textContent.includes("A calm harbor"));
  assert.equal(panel.querySelector(".count-badge").textContent, "1");
  h.all("button", panel)
    .find((b) => b.textContent.includes("모든 대화"))
    .click();
  await until(() => panel.textContent.includes("A calm harbor"), "two conversations");
  assert.equal(h.all(".generation-link", panel).length, 2);
  h.all("article", panel)
    .find((el) => el.textContent.includes("Second picture"))
    .querySelector("button:nth-child(1) + div button")
    .click();
  await until(
    () => h.all(".generation-link", panel).length === 1 && !trigger(),
    "only the first remains",
  );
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
  await until(
    () => panel.textContent.includes(result.name) && !panel.querySelector(".generation-progress"),
    "completed result",
  );
  await until(() => panel.querySelector(".result-thumbnail img"), "thumbnail from local media");
  assert.ok(!s.app.errors.some(([name]) => name === "media_chunk"));
  h.w.location.hash = "connectors";
  await until(() => view.doc.querySelector(".connector-rows details"), "connector details");
  const details = view.doc.querySelector(".connector-rows details");
  details.open = true;
  assert.match(details.textContent, /커넥터 자격 설정/);
});

test("video options and a music request reach their providers and both results are kept locally", async (t) => {
  const s = await studio(t);
  assert.match(await s.submit("short video", "minimax"), /10초 · 2K/);
  await s.submit("song", "mureka");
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
