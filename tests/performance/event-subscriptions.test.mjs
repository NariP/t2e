import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import test, { mock } from "node:test";
import { createPollStore } from "../../desktop-ui/src/lib/poll-store.ts";
import { desktopCode, openApp } from "../desktop/app.mjs";
import { botApp, screen } from "../desktop/bot-helpers.mjs";
import { mountDesktop } from "../desktop/dom-fixture.mjs";
import { cleanup } from "../desktop/fixture-host.mjs";
import { uiClock } from "../support/ui-clock.mjs";

const settle = () => new Promise((resolve) => setImmediate(resolve));

function liveStore(withReady = false) {
  let reads = 0;
  let release;
  let held = false;
  const listeners = new Set();
  const readyListeners = new Set();
  const store = createPollStore(
    0,
    () => {
      reads++;
      if (!held) return Promise.resolve(reads);
      return new Promise((resolve) => {
        release = () => resolve(reads);
      });
    },
    () => 1000,
    false,
    {
      on: (changed) => {
        listeners.add(changed);
        return () => listeners.delete(changed);
      },
      ...(withReady
        ? {
            ready: (onReady) => {
              readyListeners.add(onReady);
              onReady();
              return () => readyListeners.delete(onReady);
            },
          }
        : {}),
      slow: () => 30000,
    },
  );
  return {
    store,
    reads: () => reads,
    listeners,
    readyListeners,
    emit: () => {
      for (const fn of listeners) fn();
    },
    emitReady: () => {
      for (const fn of readyListeners) fn();
    },
    hold: (on) => {
      held = on;
    },
    release: () => release?.(),
  };
}

async function minute() {
  for (let i = 0; i < 60; i++) {
    mock.timers.tick(1000);
    await settle();
  }
}

test("a live poll store reads 60 times a minute before any change event and 2 times a minute after one, and each event costs exactly one read", async (t) => {
  mock.timers.enable({ apis: ["setTimeout"] });
  t.after(() => mock.timers.reset());
  const live = liveStore();
  const off = live.store.subscribe(() => {});
  await settle();
  assert.equal(live.reads(), 1);
  await minute();
  assert.equal(live.reads(), 61);
  live.emit();
  await settle();
  assert.equal(live.reads(), 62);
  const before = live.reads();
  await minute();
  assert.equal(live.reads() - before, 2);
  const next = live.reads();
  live.emit();
  await settle();
  assert.equal(live.reads() - next, 1);
  off();
  assert.equal(live.listeners.size, 0);
  live.emit();
  await minute();
  assert.equal(live.reads() - next, 1);
});

test("change events during an in-flight read are coalesced into exactly one follow-up read", async (t) => {
  mock.timers.enable({ apis: ["setTimeout"] });
  t.after(() => mock.timers.reset());
  const live = liveStore();
  const off = live.store.subscribe(() => {});
  t.after(off);
  await settle();
  live.hold(true);
  live.emit();
  await settle();
  const started = live.reads();
  for (let i = 0; i < 5; i++) live.emit();
  await settle();
  assert.equal(live.reads(), started);
  live.hold(false);
  live.release();
  await settle();
  await settle();
  assert.equal(live.reads(), started + 1);
});

const indexReads = (calls) =>
  calls.filter((c) => c.command === "workspace_query" && c.args.request.kind === "rendererIndex")
    .length;

test("the conversation list stops its one-second poll once change events flow and a write shows after exactly one extra list read", async (t) => {
  const calls = [];
  const clock = uiClock({ intervals: true });
  const app = await openApp(t, {
    configureWindow: clock.attach,
    language: "en",
    visible: true,
    commands: {
      workspace_query(args, forward) {
        calls.push({ command: "workspace_query", args });
        return forward();
      },
    },
  });
  const view = app.view;
  await view.click("Projects");
  await view.find(() => clock.scheduled(1000), "fast poll registered");
  const polled = indexReads(calls);
  for (let i = 1; i <= 2; i++) {
    await clock.advance(1000);
    await view.find(() => indexReads(calls) >= polled + i, "fast poll read");
    await view.find(() => clock.scheduled(1000), "next fast poll registered");
  }
  assert.ok(indexReads(calls) - polled >= 2, "polls every second before any event");
  const beforeEvent = indexReads(calls);
  view.emit("t2e:workspace-changed", null);
  await view.find(() => indexReads(calls) === beforeEvent + 1, "read after the first event");
  await view.find(() => !clock.scheduled(1000), "fast poll stopped");
  await settle();
  const quiet = indexReads(calls);
  await clock.advance(3200);
  assert.equal(indexReads(calls), quiet);
  await app.backend.invoke("workspace_mutate", {
    request: { kind: "connectProject", org: "personal", path: app.root },
  });
  const name = basename(app.root);
  await clock.advance(1200);
  assert.equal(indexReads(calls), quiet);
  assert.ok(!view.doc.body.textContent.includes(name));
  view.emit("t2e:workspace-changed", null);
  await view.find(() => view.doc.body.textContent.includes(name), "new project listed");
  await settle();
  assert.equal(indexReads(calls), quiet + 1);
});

async function installPet(backend) {
  const read = async (path) => JSON.parse(await readFile(join("addons/desktop-pet", path), "utf8"));
  await backend.invoke("artifact_library", {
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

test("the pet window re-reads exactly once per change event and stops its two-second poll once events flow", async (t) => {
  const clock = uiClock({ intervals: true });
  const app = await openApp(t, { language: "en" });
  await installPet(app.backend);
  const calls = [];
  const pet = mountDesktop(
    await desktopCode(),
    {
      invoke: (command, args) => {
        if (command === "change_events_active") return Promise.resolve(false);
        calls.push(command);
        return app.backend.invoke(command, args);
      },
    },
    { events: true, path: "/?pet=1", configureWindow: clock.attach, language: "en" },
  );
  cleanup(t, () => pet.close());
  const reads = () => calls.filter((c) => c === "pet_status").length;
  await pet.find(() => pet.doc.querySelector(".pet-caption")?.textContent === "Tii", "pet");
  await pet.find(() => clock.scheduled(2000), "pet fast poll registered");
  const polled = reads();
  await clock.advance(2000);
  await pet.find(() => reads() > polled, "polls before any event");
  pet.emit("t2e:jobs", null);
  await pet.find(() => reads() > polled + 1, "read after the event");
  await settle();
  const quiet = reads();
  let expected = quiet;
  for (const name of ["t2e:jobs", "t2e:workspace-changed"]) {
    expected++;
    pet.emit(name, null);
    await pet.find(() => reads() === expected, "read after the update");
  }
  assert.equal(reads(), quiet + 2);
  await clock.advance(4200);
  assert.equal(reads(), quiet + 2);
});

test("bot flows do not reload on a timer while idle and reload once per job update", async (t) => {
  const clock = uiClock({ intervals: true });
  const app = await botApp(t, { configureWindow: clock.attach });
  const s = screen(app);
  await app.backend.invoke("workspace_mutate", {
    request: { kind: "newBot", org: "personal", name: "Flow Watcher" },
  });
  await s.openBot("Flow Watcher");
  const lists = () =>
    app.backend.calls.filter((c) => c.command === "bot_flow" && c.args.action?.op === "list")
      .length;
  await s.view().find(() => lists() > 0, "flows listed");
  await settle();
  const quiet = lists();
  await clock.advance(3200);
  assert.equal(lists(), quiet);
  s.view().emit("t2e:jobs", null);
  await s.view().find(() => lists() > quiet, "reload after a job update");
  await settle();
  assert.equal(lists(), quiet + 1);
});

test("a live poll store with ready signal performs 0 fast polls while idle and still reads once per event", async (t) => {
  mock.timers.enable({ apis: ["setTimeout"] });
  t.after(() => mock.timers.reset());
  const live = liveStore(true);
  const off = live.store.subscribe(() => {});
  await settle();
  assert.equal(live.reads(), 1);
  await minute();
  assert.equal(live.reads(), 3, "only initial read + 2 slow 30s safety-net reads while idle");
  live.emit();
  await settle();
  assert.equal(live.reads(), 4);
  off();
  assert.equal(live.readyListeners.size, 0);
});

test("when change events are active, idle conversation list and pet window do not fast-poll before any event", async (t) => {
  const calls = [];
  const clock = uiClock({ intervals: true });
  const app = await openApp(t, {
    configureWindow: clock.attach,
    language: "en",
    visible: true,
    commands: {
      change_events_active: () => true,
      workspace_query(args, forward) {
        calls.push({ command: "workspace_query", args });
        return forward();
      },
    },
  });
  const view = app.view;
  await view.click("Projects");
  await settle();
  const quiet = indexReads(calls);
  await clock.advance(3200);
  assert.equal(indexReads(calls), quiet, "no 1s idle polling when change events are active");
  view.emit("t2e:workspace-changed", null);
  await view.find(() => indexReads(calls) > quiet, "read on workspace change event");

  await installPet(app.backend);
  const petCalls = [];
  const pet = mountDesktop(
    await desktopCode(),
    {
      invoke: (command, args) => {
        if (command === "change_events_active") return Promise.resolve(true);
        petCalls.push(command);
        return app.backend.invoke(command, args);
      },
    },
    { events: true, path: "/?pet=1", configureWindow: clock.attach, language: "en" },
  );
  cleanup(t, () => pet.close());
  const petReads = () => petCalls.filter((c) => c === "pet_status").length;
  await pet.find(() => pet.doc.querySelector(".pet-caption")?.textContent === "Tii", "pet");
  await settle();
  const petQuiet = petReads();
  await clock.advance(3200);
  assert.equal(petReads(), petQuiet, "no 2s pet idle polling when change events are active");
  pet.emit("t2e:jobs", null);
  await pet.find(() => petReads() > petQuiet, "pet reads on update event");
});
