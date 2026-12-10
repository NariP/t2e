import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { preferenceNames } from "../../src/features/organizations/settings-catalog.ts";
import { buildDesktop, mountDesktop } from "../desktop/dom-fixture.mjs";
import { buildFixtureBinary, host } from "../desktop/fixture-host.mjs";

test("AC-33 chat reads and edits all core preferences, scope choices, power and installed pet and reloads their actual profile data", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "t2e-settings-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "fixture-marker"), "synthetic");
  const binary = buildFixtureBinary("workspace-fixture");
  const maintenance = buildFixtureBinary("maintenance-fixture");
  let base;
  let system;
  let ui;
  const code = await buildDesktop();
  const open = () => {
    base = host(binary, root);
    system = host(maintenance, root);
    ui = mountDesktop(code, {
      invoke: (cmd, args) =>
        ["sleep_settings", "sleep_save", "remote_control"].includes(cmd)
          ? system.invoke(cmd, args)
          : base.invoke(cmd, args),
    });
  };
  const close = async () => {
    ui.close();
    await Promise.all([base.close(), system.close()]);
  };
  open();
  t.after(close);
  await ui.click("Codex");
  await ui.click("English");
  await ui.click("Maybe later");
  await ui.click("Workspace");
  await ui.click("New conversation");
  await ui.field("Name", "Manage settings");
  await ui.click("Save");
  async function send(text, expected, ko = false) {
    await ui.field(ko ? "메시지" : "Message", text);
    await ui.click(ko ? "보내기" : "Send");
    return ui.find(
      () =>
        [...ui.doc.querySelectorAll("main article, main [role=alert]")].find((e) =>
          e.textContent.includes(expected),
        ),
      expected,
    );
  }
  await send("settings list", "privacy.org.personal");
  await send("settings get addon.pet.window", "Install Desktop Pet first.");
  const load = async (file) => JSON.parse(await readFile(`addons/desktop-pet/${file}`, "utf8"));
  await base.invoke("artifact_library", {
    request: {
      op: "install",
      context: null,
      origin: "local:pet-settings-fixture",
      bundle: {
        manifest: await load("artifact.json"),
        files: { "panels/pet.json": await load("panels/pet.json") },
      },
    },
  });
  await ui.field("Organization", "personal");
  await ui.click("New conversation");
  await ui.field("Name", "Personal settings");
  await ui.click("Save");
  const notifications = await base.invoke("artifact_library", {
    request: {
      op: "create",
      context: { organization: "personal" },
      requestId: crypto.randomUUID(),
      bundle: {
        manifest: {
          schemaVersion: 1,
          kind: "connector",
          packageId: "settings-inbox",
          name: "Fixture notifications",
          version: "1.0.0",
          baseUrl: "https://fixture.example",
          actions: [
            { id: "read", title: "Notifications", operation: "read", path: "/notifications" },
          ],
        },
        files: {},
      },
    },
  });
  await base.invoke("inbox_action", {
    request: {
      kind: "saveSource",
      organization: "personal",
      name: "Fixture notifications",
      service: "generic",
      connector: notifications.id,
      revision: notifications.revision,
      readAction: "read",
      place: "Fixture",
      target: "",
    },
  });
  await send("settings set inbox.collection true", "inbox.collection = true · Personal");
  await send(
    "settings set inbox.rules add subject important fixture invoice",
    "subject important fixture invoice · Personal",
  );
  const opts = await send("settings list", "addon.pet.window");
  const explicit = {
    "ui.theme": "dark",
    "sidebar.collapsed": "true",
    "bot.motion": "false",
    "history.days": "42",
    "review.first": "codex",
    "review.second": "claude",
    "privacy.enabled": "false",
    "debug.stalls": "true",
  };
  const cells = preferenceNames().map((key) => [
    key,
    explicit[key] ??
      (key.startsWith("model.") || key.endsWith(".model") ? "fixture-model" : "high"),
  ]);
  for (const [key, value] of cells) {
    assert.ok(opts.textContent.includes(key));
    await send(`settings set ${key} ${value}`, `${key} = ${value} · This Mac profile`);
  }
  const other = [
    ["jobs.stall-minutes", "11"],
    ["sleep.during-work", "false"],
    ["sleep.window", "23:00-06:30"],
    ["privacy.org.personal", "true"],
    ["addon.pet.window", "true"],
    ["remote.restore", "false"],
  ];
  for (const [key, value] of other)
    await send(`settings set ${key} ${value}`, `${key} = ${value} · This Mac profile`);
  await send("settings set history.days 4000", "0–3650");
  await send("settings set language ko", "language = ko");
  assert.equal(ui.doc.documentElement.lang, "ko");
  await send("설정 조회 봇 움직임", "bot.motion = false · 이 Mac의 프로필", true);
  await send("설정 변경 언어 en", "language = en", true);
  await close();
  open();
  await ui.click("Connections");
  await ui.find(() => ui.doc.body.textContent.includes("Setup complete."), "reopened profile");
  await ui.click("Workspace");
  await ui.click("Personal settings");
  for (const [key, value] of [...cells, ...other])
    await send(`settings get ${key}`, `${key} = ${value} · This Mac profile`);
  await send("settings get inbox.collection", "inbox.collection = true · Personal");
  await send("settings get inbox.rules", "subject important fixture invoice · Personal");
  await ui.click("Settings");
  await ui.find(
    () =>
      ui.doc.documentElement.dataset.theme === "dark" &&
      ui.doc.documentElement.dataset.botMotion === "false",
    "applied preferences",
  );
  const field = (name) =>
    [...ui.doc.querySelectorAll("label")].find((el) => el.firstChild?.textContent.trim() === name)
      ?.control;
  assert.equal(field("Keep automatic run records").value, "42");
  assert.equal(field("First mutual reviewer").value, "codex");
  assert.equal(field("Codex effort").value, "high");
  await ui.click("Workspace");
  await ui.click("New conversation");
  await ui.field("Name", "Check saved preferences");
  await ui.click("Save");
  await ui.field("Message", "settings get model.codex");
  await ui.click("Send");
  await ui.find(
    () => ui.doc.body.textContent.includes("model.codex = fixture-model · This Mac profile"),
    "native saved workspace reply",
  );
  assert.equal(base.calls.filter((c) => c.command === "workspace_run").length, 0);
});
