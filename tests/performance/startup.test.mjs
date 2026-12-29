import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { installDirect } from "../desktop/addon-helpers.mjs";
import { openApp } from "../desktop/app.mjs";
import { dom } from "../desktop/conversation-helpers.mjs";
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
    const thread = db.prepare("INSERT INTO threads(id,space_id,title) VALUES(?,?,?)");
    const message = db.prepare("INSERT INTO messages(thread_id,role,body) VALUES(?,'user',?)");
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

test("cold start and rapid searches keep 528 conversations, journals, outputs and requests scoped", async (t) => {
  const orgs = ["personal", "alpha", "beta", "gamma"];
  const organizations = {
    organizations: orgs.map((id) => ({ id, name: id.toUpperCase(), color: "#487b69" })),
    current: null,
    accounts: [],
    defaults: [],
  };
  const tasks = orgs.map((org) => ({
    id: org,
    text: `needle-request-${org}`,
    org,
    agent: "Codex",
    state: "draft",
    createdAt: "2026-01-01T00:00:00Z",
  }));
  const transferred = [];
  const root = await mkdtemp(join(tmpdir(), "t2e-cold-"));
  cleanup(t, () => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "fixture-marker"), "synthetic");
  const seed = host(buildFixtureBinary("workspace-fixture"), root);
  cleanup(t, () => seed.close());
  const studioFile = async (file) =>
    JSON.parse(await readFile(join("addons/creative-studio", file), "utf8"));
  await installDirect(
    { backend: seed },
    {
      manifest: await studioFile("artifact.json"),
      files: { "panels/materials.json": await studioFile("panels/materials.json") },
    },
    "local:/synthetic/creative-studio",
  );
  await seed.close();
  const db = new DatabaseSync(join(root, "workspace.sqlite3"));
  const day = "2026-01-01";
  const projects = new Map();
  try {
    db.exec("BEGIN IMMEDIATE");
    for (const org of orgs) {
      const spaces = [];
      for (const kind of ["project", "project", "project", "bot", "bot", "today"]) {
        const isShared = kind === "today";
        const id = isShared ? "today" : `${org}-${kind}-${spaces.length}`;
        let path = null;
        if (kind === "project") {
          const folder = join(root, id);
          await mkdir(folder);
          path = await realpath(folder);
          if (!spaces.length) {
            projects.set(org, id);
            await writeFile(join(folder, `needle-${org}.png`), Buffer.from([1, 2, 3]));
          }
        }
        db.prepare("INSERT OR IGNORE INTO spaces(id,kind,name,org,path) VALUES(?,?,?,?,?)").run(
          id,
          kind,
          id,
          isShared ? "" : org,
          path,
        );
        spaces.push(id);
      }
      db.prepare(
        "INSERT INTO journal(kind,org,day,tag,title,body) VALUES('journal',?,?,'',?,'')",
      ).run(org, day, `needle-journal-${org}`);
      for (let i = 0; i < 132; i++) {
        const id = `${org}-${i}`;
        db.prepare("INSERT INTO threads(id,space_id,title) VALUES(?,?,?)").run(
          id,
          spaces[i % spaces.length],
          `needle-thread-${id}`,
        );
        db.prepare("INSERT INTO messages(thread_id,role,body) VALUES(?,'assistant',?)").run(
          id,
          `NOT_FOR_STARTUP-${id}`,
        );
      }
    }
    db.exec("COMMIT");
  } finally {
    db.close();
  }
  const app = await openApp(t, {
    root,
    language: "ko",
    visible: true,
    sections: { organizations },
    storage: { "my-agent.tasks": JSON.stringify(tasks) },
    commands: {
      connector_catalog: () => [],
      async workspace_query(args, forward) {
        const data = await forward();
        transferred.push({ args, data });
        return data;
      },
    },
  });
  const view = app.view;
  const h = dom(view);
  await view.click("프로젝트");
  await view.find(() => view.doc.querySelector(".project-nav-session"), "project list");
  const index = transferred.find((row) => row.data?.rows?.sessions?.length === 528);
  assert.ok(index);
  assert.equal(index.data.rows.projects.length, 12);
  assert.equal(index.data.rows.bots.length, 8);
  const bytes = Buffer.byteLength(JSON.stringify(index.data));
  assert.ok(bytes < 256 * 1024, `${bytes} bytes`);
  assert.equal(
    transferred.filter((row) => ["messages", "messageFeed"].includes(row.args.request.kind)).length,
    0,
  );
  assert.ok(!JSON.stringify(transferred).includes("NOT_FOR_STARTUP"));
  t.diagnostic(`528 sessions, ${bytes} bytes, zero message bodies`);
  view.doc.defaultView.location.hash = "vault";
  const query = (request) => app.backend.invoke("workspace_query", { request });
  for (const org of orgs) {
    await h.choose("조직 태그", org.toUpperCase());
    const journal = await query({ kind: "entries", org, tag: "", start: day, end: day });
    assert.deepEqual(
      journal.map((row) => row.title),
      [`needle-journal-${org}`],
    );
    const items = await app.backend.invoke("creative_index", {
      organization: org,
      search: "needle",
      offset: 0,
    });
    assert.deepEqual(
      items.items.map((item) => item.name),
      [`needle-${org}.png`],
    );
    assert.equal(items.threads.length, 110);
    assert.ok(items.threads.every((row) => row.space !== "today"));
    assert.ok(items.threads.every((row) => row.title.startsWith(`needle-thread-${org}-`)));
    const threads = await query({
      kind: "threads",
      space: projects.get(org),
      search: "needle",
      archived: false,
    });
    assert.equal(threads.length, 22);
    assert.ok(threads.every((row) => row.id.startsWith(`${org}-`)));
    await view.click("빠르게 찾기");
    const field = await view.find(
      () => view.doc.querySelector('input[aria-label="검색어"]'),
      "search",
    );
    for (const value of ["n", "nee", "needle", "needle-request"]) h.type(field, value);
    await view.find(
      () =>
        view.doc.querySelector(".search-results")?.textContent.includes(`needle-request-${org}`),
      "scoped result",
    );
    assert.equal(view.doc.querySelector(".search-results").children.length, 1);
    h.key(field, "Escape");
    await view.find(() => !view.doc.querySelector(".search-results"), "closed");
  }
});
