import assert from "node:assert/strict";
import { mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { openApp } from "./app.mjs";
import { botApp, helpers, screen } from "./bot-helpers.mjs";
import {
  act,
  dom,
  folder,
  models,
  organizations,
  problems,
  until,
} from "./conversation-helpers.mjs";

const card = await readFile("tests/creative/fixtures/slide.png");
const clip = await readFile("tests/creative/fixtures/clip.mp4");
const tune = await readFile("tests/creative/fixtures/audio.wav");
const files = [
  ["card-1.png", "image/png", card],
  ["card-2.png", "image/png", card],
  ["clip.mp4", "video/mp4", clip],
  ["tune.wav", "audio/wav", tune],
];

test("pictures, a video and audio in a conversation answer open full-window in screen order, zoom up to 8x and back to fit, move left and right, and Keep in panel shows the item in the work panel", async (t) => {
  const reads = [];
  const app = await openApp(t, {
    language: "ko",
    visible: true,
    sections: { organizations },
    commands: {
      artifact_preview: async (args, forward) => {
        reads.push(args);
        return Uint8Array.from(await forward()).buffer;
      },
    },
  });
  const ready = { installed: true, subscription: true };
  await writeFile(join(app.root, "fixture-models.json"), JSON.stringify(models));
  await writeFile(
    join(app.root, "fixture-engines.json"),
    JSON.stringify({ nodeFound: true, claude: ready, codex: ready, gemini: ready }),
  );
  const path = await folder(app, "sample-app");
  for (const [name, , bytes] of files) await writeFile(join(path, name), bytes);
  const { id: project } = await act(app, { kind: "connectProject", org: "personal", path });
  const { id } = await act(app, { kind: "newThread", space: project, title: "Card news" });
  await act(app, {
    kind: "localExchange",
    id,
    text: "Show the drafts",
    answer: [
      `![card-1.png](${join(path, "card-1.png")}) ![card-2.png](${join(path, "card-2.png")})`,
      `[clip.mp4](${join(path, "clip.mp4")}) [tune.wav](${join(path, "tune.wav")})`,
    ].join("\n\n"),
  });
  const view = await app.restart();
  const w = view.doc.defaultView;
  const blobs = new Map();
  Object.assign(w.URL, {
    createObjectURL: (blob) => {
      const url = `blob:https://fixture.invalid/${blobs.size + 1}`;
      blobs.set(url, blob);
      return url;
    },
    revokeObjectURL: () => {},
  });
  const bytesOf = async (url) => Buffer.from(await blobs.get(url).arrayBuffer());
  const ui = dom(view);
  await ui.openProjects();
  await ui.click("sample-app");
  await ui.click("Card news");
  const opener = (name) => view.doc.querySelector(`[aria-label="${name} 크게 보기"]`);
  for (const [name] of files) await until(() => opener(name), `${name} in the conversation`);
  opener("card-1.png").click();
  const box = () => view.doc.querySelector(".media-lightbox");
  const img = await until(
    () => box()?.querySelector('img[alt="card-1.png"]'),
    "full-window picture",
  );
  assert.ok((await bytesOf(img.getAttribute("src"))).equals(card));
  assert.ok(opener("card-1.png").querySelector("img"), "thumbnail drawn in the answer");
  const gallery = view.doc.querySelector('.media-gallery[aria-label="미리보기"]');
  assert.equal(gallery.querySelectorAll("li").length, 1, "only the linked video is listed below");
  assert.match(gallery.querySelector("video").getAttribute("src"), /^blob:.*#t=0\.1$/);
  assert.deepEqual(JSON.parse(JSON.stringify(reads[0])), {
    projectId: project,
    path: join(path, "card-1.png"),
    sessionId: id,
  });
  assert.equal(box().getAttribute("role"), "dialog");
  assert.match(box().textContent, /1 \/ 4/);
  const inBox = (name) =>
    [...box().querySelectorAll("button")].find(
      (b) => b.getAttribute("aria-label") === name || b.textContent.trim() === name,
    );
  const thumb = box().querySelector('[role="slider"][aria-label="이미지 확대"]');
  assert.equal(thumb.getAttribute("aria-valuemin"), "1");
  assert.equal(thumb.getAttribute("aria-valuemax"), "8");
  assert.equal(inBox("화면에 맞춤").disabled, true);
  assert.equal(inBox("이전 소재").disabled, true);
  ui.key(thumb, "End");
  await until(() => thumb.getAttribute("aria-valuenow") === "8", "zoomed to 8x");
  assert.equal(inBox("화면에 맞춤").disabled, false);
  inBox("화면에 맞춤").click();
  await until(() => thumb.getAttribute("aria-valuenow") === "1", "back to fit");
  inBox("다음 소재").click();
  await until(() => box().querySelector('img[alt="card-2.png"]'), "second card");
  assert.match(box().textContent, /2 \/ 4/);
  ui.key(box(), "ArrowRight");
  const video = await until(() => box().querySelector("video"), "video");
  assert.ok((await bytesOf(video.getAttribute("src"))).equals(clip));
  assert.match(box().textContent, /3 \/ 4/);
  inBox("다음 소재").click();
  const audio = await until(() => box().querySelector("audio"), "audio");
  assert.ok((await bytesOf(audio.getAttribute("src"))).equals(tune));
  assert.equal(inBox("다음 소재").disabled, true);
  inBox("이전 소재").click();
  await until(() => box().querySelector("video"), "back to the video");
  inBox("패널에 두기").click();
  await until(() => !box(), "full-window view closed");
  const panel = await until(
    () => view.doc.querySelector('#workbench-panel [role="tabpanel"][aria-label="소재 뷰어"]'),
    "media tab",
  );
  const pinned = await until(() => panel.querySelector("video"), "pinned video");
  assert.ok((await bytesOf(pinned.getAttribute("src"))).equals(clip));
  assert.match(panel.textContent, /clip\.mp4/);
  assert.deepEqual(problems(app), []);
});

test("pictures and videos a bot saved in its own folder show as thumbnails under its answer, and a deleted file says so", async (t) => {
  const app = await botApp(t, {
    commands: {
      engines_status: () => {
        const ready = { installed: true, subscription: true };
        return { nodeFound: true, claude: ready, codex: ready, gemini: ready };
      },
      artifact_preview: async (_args, forward) => Uint8Array.from(await forward()).buffer,
    },
  });
  const h = helpers(app);
  const s = screen(app);
  const bot = await h.act({ kind: "newBot", org: "personal", name: "Editor" });
  const chat = await h.act({ kind: "newThread", space: bot.id, title: "Pilot" });
  const home = join(await realpath(app.root), "agent-home", chat.id, "cuts");
  await mkdir(home, { recursive: true });
  for (const [name, , bytes] of files) await writeFile(join(home, name), bytes);
  await rm(join(home, "card-2.png"));
  await h.act({
    kind: "localExchange",
    id: chat.id,
    text: "Make the pilot",
    answer: files.map(([name]) => `- [${name}](file://${encodeURI(join(home, name))})`).join("\n"),
  });
  await app.restart();
  Object.assign(s.w().URL, {
    createObjectURL: () => "blob:https://fixture.invalid/thumb",
    revokeObjectURL: () => {},
  });
  await s.openBot("Editor");
  const gallery = await until(() => s.doc().querySelector(".media-gallery"), "thumbnails");
  await until(
    () => gallery.querySelector("img") && gallery.querySelector("video"),
    "picture and video",
  );
  await until(() => gallery.textContent.includes("파일이 지워졌어요"), "deleted file notice");
  assert.equal(gallery.querySelectorAll("li").length, 3, "audio stays a link");
  gallery.querySelector('[aria-label="clip.mp4 크게 보기"]').click();
  await until(() => s.doc().querySelector(".media-lightbox video"), "video opened large");
});
