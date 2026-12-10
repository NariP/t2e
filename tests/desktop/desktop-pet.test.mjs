import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { desktopCode } from "./app.mjs";
import {
  act,
  ask,
  conversationApp,
  dom,
  problems,
  projectWith,
  until,
} from "./conversation-helpers.mjs";
import { mountDesktop } from "./dom-fixture.mjs";
import { cleanup } from "./fixture-host.mjs";

async function installPet(app) {
  const read = async (path) => JSON.parse(await readFile(join("addons/desktop-pet", path), "utf8"));
  await app.backend.invoke("artifact_library", {
    request: {
      op: "install",
      origin: "local:desktop-pet",
      bundle: {
        manifest: await read("artifact.json"),
        files: { "panels/pet.json": await read("panels/pet.json") },
      },
      context: null,
    },
  });
}

async function petWindow(t, app) {
  const calls = [];
  const view = mountDesktop(
    await desktopCode(),
    {
      invoke: (command, args) => {
        calls.push({ command, args });
        return app.backend.invoke(command, args);
      },
    },
    { events: true, path: "/?pet=1" },
  );
  cleanup(t, () => view.close());
  return { view, calls };
}

function running(app, thread, on) {
  const db = new DatabaseSync(join(app.root, "workspace.sqlite3"), { timeout: 5000 });
  try {
    if (!on) return db.prepare("DELETE FROM run_jobs WHERE thread=?").run(thread);
    const now = Math.floor(Date.now() / 1000);
    const id = `fixture-run-${thread}`;
    const job = {
      id,
      scope: thread,
      kind: "chat",
      state: "running",
      nextAt: now,
      leaseUntil: now + 3600,
    };
    db.prepare("INSERT INTO run_jobs(id,thread,record,started) VALUES(?,?,?,?)").run(
      id,
      thread,
      JSON.stringify(job),
      now,
    );
  } finally {
    db.close();
  }
}

async function threadOf(app, project) {
  const [thread] = await until(async () => {
    const rows = await ask(app, { kind: "threads", space: project, search: "", archived: false });
    return rows.length ? rows : null;
  }, `${project} conversation`);
  return thread.id;
}

test("the desktop pet turns on from settings, shows running work, drags its window and shows a bubble for each conversation waiting for confirmation", async (t) => {
  const app = await conversationApp(t);
  await installPet(app);
  const personal = await projectWith(app, "sample-app", "personal");
  const builder = await projectWith(app, "build-app", "personal");
  const view = await app.restart();
  const ui = dom(view);

  view.doc.defaultView.location.hash = "home";
  await ui.click("연결 및 설정");
  const toggle = await until(
    () =>
      ui
        .all(".settings-panel button")
        .find(
          (b) =>
            b.textContent.trim() === "켜기" &&
            b.closest(".settings-row")?.textContent.includes("티투이"),
        ),
    "pet toggle",
  );
  const before = app.backend.calls.length;
  toggle.click();
  await until(
    () =>
      ui
        .all(".settings-panel button")
        .some(
          (b) =>
            b.textContent.trim() === "끄기" &&
            b.closest(".settings-row")?.textContent.includes("티투이"),
        ),
    "pet shown as on",
  );
  const sets = app.backend.calls.slice(before).filter((c) => c.command === "pet_set");
  assert.ok(sets.length >= 1);
  assert.deepEqual([...new Set(sets.map((c) => c.args.enabled))], [true]);
  assert.deepEqual(await app.backend.invoke("read_profile_section", { section: "desktop-pet" }), {
    enabled: true,
  });
  await ui.click("오늘");

  const { id: build } = await act(app, { kind: "newThread", space: builder.id, title: "Build" });
  running(app, build, true);
  await ui.openProjects();
  await ui.click("sample-app");
  await ui.send("Fixture approval request");
  await until(() => view.doc.querySelector(".approval-card"), "approval card");

  const pet = await petWindow(t, app);
  const caption = () => pet.view.doc.querySelector(".pet-caption")?.textContent;
  const bubble = () => pet.view.doc.querySelector(".pet-bubble");
  await until(() => caption() === "1개 작업 중", "running work count");
  await until(() => bubble()?.textContent === "확인이 필요해요Fixture approval request", "bubble");
  assert.match(pet.view.doc.querySelector(".pet-drag img").getAttribute("src"), /t2e-talk-/);

  const w = pet.view.doc.defaultView;
  pet.view.doc
    .querySelector(".pet-drag")
    .dispatchEvent(new w.MouseEvent("pointerdown", { bubbles: true, button: 0 }));
  await until(() => pet.calls.some((c) => c.command === "pet_drag"), "drag request");
  assert.deepEqual({ ...pet.calls.find((c) => c.command === "pet_drag").args }, {});

  running(app, build, false);
  await until(() => caption() === "T2E", "work count clears when the run ends");
  assert.deepEqual(problems(app), []);
});

test("clicking the pet bubble opens the waiting conversation, hidden organizations are not mentioned, and no macOS notification is used", async (t) => {
  const app = await conversationApp(t);
  await installPet(app);
  const personal = await projectWith(app, "sample-app", "personal");
  const company = await projectWith(app, "company-app", "company");
  const view = await app.restart();
  const ui = dom(view);
  await ui.openProjects();
  for (const name of ["company-app", "sample-app"]) {
    await ui.click(name);
    await ui.send("Fixture approval request");
    await until(
      () =>
        ui.all(".approval-card").some((c) => c.textContent.includes("Proceed with the review?")),
      `${name} approval card`,
    );
  }
  const mine = await threadOf(app, personal.id);
  const theirs = await threadOf(app, company.id);

  const pet = await petWindow(t, app);
  const bubble = () => pet.view.doc.querySelector(".pet-bubble");
  await until(() => bubble()?.textContent === "확인 대기 2건", "two waiting");

  await app.backend.invoke("write_profile_section", {
    section: "preferences",
    value: {
      ...((await app.backend.invoke("read_profile_section", { section: "preferences" })) ?? {}),
      privacy: { enabled: true, organizations: ["company"], bots: [], shared: true },
    },
  });
  await until(
    () => bubble()?.textContent === "확인이 필요해요Fixture approval request",
    "only the visible organization's conversation",
    8000,
  );
  assert.ok(!pet.view.doc.body.textContent.includes("2건"));

  view.doc.defaultView.location.hash = "home";
  await until(
    () => !view.doc.querySelector(".approval-card"),
    "conversation closed in the main window",
  );
  const before = pet.calls.length;
  bubble().click();
  const opened = await until(
    () => pet.calls.slice(before).find((c) => c.command === "pet_open"),
    "open request",
  );
  assert.deepEqual({ ...opened.args }, { thread: mine });
  assert.notEqual(mine, theirs);
  const target = await app.backend.invoke("pet_open", { thread: mine });
  assert.equal(target.id, mine);
  await assert.rejects(app.backend.invoke("pet_open", { thread: theirs }), /no longer waiting/);
  view.emit("t2e:pet-open", target);
  await until(
    () => ui.all(".approval-card").some((c) => c.textContent.includes("Proceed with the review?")),
    "waiting conversation opened in the main window",
  );
  const used = [...new Set(pet.calls.map((c) => c.command))].sort();
  assert.deepEqual(used, ["pet_open", "pet_status"]);
  assert.ok(!app.backend.calls.some((c) => /notif/i.test(c.command)));
});
