import assert from "node:assert/strict";
import { cp } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { installFromFolder, ui } from "./addon-helpers.mjs";
import { openApp } from "./app.mjs";

const organizations = {
  organizations: [{ id: "personal", name: "Personal", color: "#487b69" }],
  current: "personal",
  accounts: [],
  defaults: [],
};

async function chooseOption(view, h, label, option) {
  const trigger = await view.find(
    () => view.doc.querySelector(`[role="combobox"][aria-label="${label}"]:not([data-disabled])`),
    `${label} select`,
  );
  h.key(trigger, "Enter");
  const item = await view.find(() => h.byText('[role="option"]', option), `${option} option`);
  item.click();
  await view.find(() => trigger.textContent.includes(option), `${option} chosen`);
}

async function composerMenu(view) {
  await view.click("추가 메뉴");
  const menu = await view.find(
    () => view.doc.querySelector('.composer-tools-popover[aria-label="추가 메뉴"]'),
    "composer menu",
  );
  const items = [...menu.querySelectorAll("button")].map((b) => b.textContent.trim());
  await view.click("추가 메뉴");
  return items;
}

test("a new install opens the bundled simulator and notification settings, collects a new notice into the inbox, and shows the YouTube player only after its add-on is installed", async (t) => {
  const app = await openApp(t, { language: "ko", sections: { organizations } });
  await app.backend.invoke("fixture_bundled_addons");
  const view = await app.restart();
  const h = ui(view);
  assert.equal(view.doc.querySelector('[aria-label="음악 플레이어"]'), null);
  await view.click("오늘");
  assert.ok(!(await composerMenu(view)).includes("YouTube"));
  const composer = await view.find(
    () => view.doc.querySelector('textarea[aria-label="T2E에게 요청"]'),
    "composer",
  );
  h.type(composer, "/simulator");
  await view.click("요청 보내기");
  await view.find(() => h.tabs().includes("시뮬레이터"), "simulator tab");
  await view.find(
    () => h.activeBody()?.querySelector('section.simulator-panel[aria-label="시뮬레이터"]'),
    "simulator panel",
  );
  assert.ok(
    !app.errors.some(([command]) => command === "simulator_control"),
    JSON.stringify(app.errors),
  );
  await app.backend.invoke("artifact_library", {
    request: {
      op: "create",
      requestId: crypto.randomUUID(),
      context: { organization: "personal" },
      bundle: {
        manifest: {
          schemaVersion: 1,
          packageId: "3d8f1a62-7b4c-4e9d-a5f0-2c6e8b1d9a37",
          name: "Sample notices",
          version: "1.0.0",
          kind: "connector",
          baseUrl: "https://notices.example.invalid",
          actions: [{ id: "list", title: "List notices", operation: "read", path: "/notices" }],
        },
        files: {},
      },
    },
  });
  await view.click("알림함");
  await view.click("수집 설정");
  await chooseOption(view, h, "커넥터", "Sample notices");
  await view.click("소스 등록");
  await view.find(() => view.doc.body.textContent.includes("아직 수집하지 않았어요"), "source");
  await view.click("지금 수집");
  await view.find(
    () => view.doc.querySelector(".inbox-list")?.textContent.includes("Sample sender"),
    "collected notice",
  );
  await cp(join(process.cwd(), "addons/youtube-player"), join(app.root, "fixture-package"), {
    recursive: true,
  });
  const details = await installFromFolder(app, view, h);
  assert.equal(details.헤더, "YouTube (버튼)");
  const player = await view.find(
    () => view.doc.querySelector('header.topbar [aria-label="음악 플레이어"]'),
    "player header button",
  );
  assert.ok(player);
  await view.click("오늘");
  assert.ok((await composerMenu(view)).includes("YouTube"));
  const ask = async (text) => {
    const box = await view.find(
      () => view.doc.querySelector('textarea[aria-label="T2E에게 요청"]'),
      "composer",
    );
    h.type(box, text);
    await view.click("요청 보내기");
  };
  const runs = () => app.backend.calls.filter((c) => c.command === "workspace_run").length;
  const before = runs();
  const playerPanels = () => view.doc.querySelectorAll(".youtube-panel");
  await ask("/youtube");
  await view.find(() => h.tabs().includes("YouTube"), "player tab from the slash command");
  const panel = await view.find(() => view.doc.querySelector(".youtube-panel"), "player panel");
  assert.ok(!panel.closest("[hidden]"), "the player panel is shown in its tab");
  player.click();
  const mini = await view.find(
    () => view.doc.querySelector('.youtube-mini-popover[aria-label="음악 플레이어"]'),
    "header mini player",
  );
  assert.match(mini.textContent, /재생할 영상을 선택하세요|재생할 음악을 선택해 주세요/);
  h.key(mini, "Escape");
  await view.find(() => !view.doc.querySelector(".youtube-mini-popover"), "mini player closed");
  await view.click("YouTube 닫기");
  await view.find(() => !h.tabs().includes("YouTube"), "player tab closed");
  assert.equal(playerPanels().length, 1, "the player stays alive after its tab closes");
  assert.equal(playerPanels()[0], panel);
  assert.ok(panel.closest("[hidden]"), "the closed player is hidden, not removed");
  await ask("유튜브");
  await view.find(() => h.tabs().includes("YouTube"), "player tab from a typed request");
  assert.equal(playerPanels()[0], panel);
  assert.ok(!panel.closest("[hidden]"));
  assert.equal(runs(), before, "player requests never reach the runner");
  const manager = await h.openSettingsTab("애드온");
  assert.match(manager.textContent, /Device simulator 1\.0\.0/);
  assert.match(manager.textContent, /YouTube player \(unofficial\) 1\.0\.0/);
});
