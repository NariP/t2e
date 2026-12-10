import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openApp } from "./app.mjs";
import { act, dom, folder, models, until } from "./conversation-helpers.mjs";
import { cleanup } from "./fixture-host.mjs";

const organizations = {
  organizations: [{ id: "personal", name: "Personal", color: "#487b69" }],
  current: "personal",
  accounts: [],
  defaults: [],
};
const pixel = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  "base64",
);
const previewId = "5b0f8a52-3c1d-4e7a-9f26-0d4b8c1e7a93";
const url = `https://sample-mac.tailnet.invalid/api/preview/${previewId}`;

async function artifacts(t, share) {
  const calls = [];
  const root = await mkdtemp(join(tmpdir(), "t2e-preview-"));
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
    commands: {
      preview_create: (args) => {
        calls.push(["preview_create", { ...args }]);
        return share(args);
      },
    },
  });
  const path = await folder(app, "sample-app");
  await writeFile(join(path, "summary.png"), pixel);
  const { id: projectId } = await act(app, { kind: "connectProject", org: "personal", path });
  const view = await app.restart();
  Object.defineProperty(view.doc.defaultView, "crypto", { configurable: true, value: webcrypto });
  const ui = dom(view);
  await ui.openProjects();
  await ui.click("sample-app");
  await ui.send("Start");
  await ui.shows("Local runner response");
  const box = await ui.composer();
  ui.type(box, "/artifacts");
  (
    await until(
      () =>
        ui
          .all('[role="option"]')
          .find((el) => el.querySelector("strong")?.textContent === "/artifacts"),
      "/artifacts option",
    )
  ).click();
  const card = await until(
    () =>
      ui
        .all("article.tool-card")
        .find((el) => el.querySelector("strong")?.textContent === "summary.png"),
    "summary.png in results",
  );
  const phone = [...card.querySelectorAll("button")].find(
    (b) => b.textContent.trim() === "폰에서 보기",
  );
  return { app, view, ui, calls, card, phone, projectId };
}

test("Show on phone for a chosen project file publishes a time-limited snapshot of that file and shows its link", async (t) => {
  const { view, calls, phone, projectId } = await artifacts(t, (args) => ({
    id: previewId,
    projectId: args.projectId,
    source: args.path,
    name: "summary.png",
    kind: "image",
    url,
  }));
  phone.click();
  const link = await until(
    () => [...view.doc.querySelectorAll("a")].find((a) => a.textContent === url),
    "preview link",
  );
  assert.equal(calls.length, 1);
  const [command, args] = calls[0];
  assert.equal(command, "preview_create");
  assert.deepEqual(Object.keys(args).sort(), ["path", "projectId"]);
  assert.equal(args.projectId, projectId);
  assert.equal(args.path, "summary.png");
  assert.equal(link.getAttribute("href"), url);
  assert.match(link.closest(".tool-card").textContent, /휴대폰 미리보기/);
});

test("Show on phone while remote access is off says what to do in plain words and creates no link", async (t) => {
  const { view, calls, phone } = await artifacts(t, () => {
    throw "먼저 원격 연결을 켜 주세요.";
  });
  phone.click();
  const alert = await until(
    () => view.doc.querySelector('.tool-pane [role="alert"]'),
    "error line",
  );
  assert.equal(calls.length, 1);
  assert.equal(alert.textContent, "먼저 원격 연결을 켜 주세요.");
  assert.equal(
    [...view.doc.querySelectorAll("a")].some((a) => a.textContent.includes("/api/preview/")),
    false,
  );
  assert.equal(phone.disabled, false, "the button can be pressed again");
});
