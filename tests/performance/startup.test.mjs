import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { openApp } from "../desktop/app.mjs";
import { buildFixtureBinary, cleanup, host } from "../desktop/fixture-host.mjs";

async function populatedProfile(t) {
  const root = await mkdtemp(join(tmpdir(), "t2e-startup-"));
  cleanup(t, () => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "fixture-marker"), "synthetic");
  const seed = host(buildFixtureBinary("workspace-fixture"), root);
  const act = (request) => seed.invoke("workspace_mutate", { request });
  await act({ kind: "newBot", org: "personal", name: "Summary bot" });
  const project = await act({ kind: "connectProject", org: "personal", path: root });
  await seed.close();
  const db = new DatabaseSync(join(root, "workspace.sqlite3"));
  try {
    db.exec("BEGIN");
    const thread = db.prepare("INSERT INTO threads(id,space,title) VALUES(?,?,?)");
    const message = db.prepare("INSERT INTO messages(thread,role,body) VALUES(?,'user',?)");
    for (let i = 0; i < 40; i++) {
      const id = i.toString(16).padStart(32, "0");
      thread.run(id, project.id, `Test conversation ${i}`);
      for (let j = 0; j < 50; j++)
        message.run(id, `only in thread ${i} at ${j} ${"x".repeat(900)}`);
    }
    db.exec("COMMIT");
  } finally {
    db.close();
  }
  return root;
}

const conversationRows = (view) =>
  [...view.doc.querySelectorAll("button")].filter((el) =>
    /^Test conversation \d+$/.test(el.textContent.trim()),
  );

test("starting a populated profile and browsing 40 conversations loads zero message bodies until one is opened", async (t) => {
  const root = await populatedProfile(t);
  const transferred = [];
  const app = await openApp(t, {
    root,
    language: "ko",
    visible: true,
    commands: {
      async workspace_query(args, forward) {
        const data = await forward();
        transferred.push({ args, data });
        return data;
      },
    },
  });
  const view = app.view;
  await view.click("프로젝트");
  await view.find(() => conversationRows(view).length, "listed conversations");
  await view
    .find(
      () =>
        [...view.doc.querySelectorAll("button")].find((el) =>
          /대화 더 보기$/.test(el.getAttribute("aria-label") ?? ""),
        ),
      "more conversations",
    )
    .then((more) => more.click());
  await view.find(() => conversationRows(view).length === 40, "all 40 conversations listed");
  await view.click("봇");
  await view.find(() => view.doc.body.textContent.includes("Summary bot"), "bot list");
  await view.click("오늘");
  await view.click("프로젝트");
  await view.find(() => conversationRows(view).length, "listed conversations again");
  const bodies = () =>
    transferred.filter((r) => ["messages", "messageFeed"].includes(r.args.request.kind));
  assert.equal(bodies().length, 0);
  assert.ok(!JSON.stringify(transferred).includes("only in thread"));
  const lists = transferred.filter((r) => r.args.request.kind === "rendererIndex");
  const listed = lists.find((r) => r.data.rows?.sessions.length >= 40);
  assert.ok(listed, "the list carries every conversation");
  const rows = listed.data.rows.sessions;
  assert.ok(Buffer.byteLength(JSON.stringify(listed.data)) / rows.length < 9000);
  await view.find(
    () =>
      transferred.some(
        (r) =>
          r.args.request.kind === "rendererIndex" &&
          r.args.known === r.data.revision &&
          !r.data.rows &&
          Buffer.byteLength(JSON.stringify(r.data)) < 200,
      ),
    "unchanged list delivered as a conditional receipt",
  );
  const row = conversationRows(view).at(-1);
  const n = Number(row.textContent.trim().split(" ").at(-1));
  row.click();
  await view.find(
    () => view.doc.body.textContent.includes(`only in thread ${n} at`),
    "explicitly opened body",
  );
  assert.deepEqual(
    [...new Set(bodies().map((r) => r.args.request.id))],
    [n.toString(16).padStart(32, "0")],
  );
  assert.ok(!view.doc.body.textContent.includes(`only in thread ${n === 0 ? 1 : n - 1} at`));
});
