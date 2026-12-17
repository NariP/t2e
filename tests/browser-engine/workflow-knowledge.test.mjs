import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { register } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const ORIGINAL = JSON.parse(
  readFileSync(
    new URL("../../integrations/browser-engine/knowledge/workflows.json", import.meta.url),
    "utf8",
  ),
);

function ticketDocument() {
  const document = structuredClone(ORIGINAL);
  const rule = structuredClone(document.workflows[0]);
  Object.assign(rule, {
    id: "ticket-approval",
    match: [{ hosts: ["tickets.test"], pathPattern: "/board" }],
  });
  rule.entities = {
    idPattern: "TASK-[A-Z]+",
    textIdPattern: String.raw`\bTASK-[A-Z]+\b`,
    defaultType: "ticket",
    routes: [],
    types: [{ type: "ticket", attribute: "data-ticket-id", queryKeys: ["ticket"] }],
  };
  Object.assign(rule.table, {
    requireRoute: false,
    attribute: "data-record",
    cellSelector: "[data-record]",
    cellPattern: "^(TASK-[A-Z]+):([^:]+)$",
    nameFieldPattern: "^title$",
    selectionField: "pick",
    nameSources: [{ selector: ".record-title" }],
  });
  rule.review.columns = {
    count: 5,
    selection: 1,
    name: 0,
    change: 3,
    error: 4,
    labels: { 3: ["Delta"], 4: ["Problem"] },
    types: { Task: "ticket" },
  };
  Object.assign(rule.review, {
    emptyErrors: ["", "Clear"],
    ignoredOptions: ["Accept invalid tasks"],
    deferredChanges: [],
    deferredValuePattern: "[0-9]+",
  });
  Object.assign(rule.commit, {
    labelPattern: "Approve",
    protectedLabelPattern: "Approve",
    openingLabelPattern: "Review",
    scopeQuery: "workspace",
    draftPattern: "Pending",
    publishedPattern: "Released",
    statusOnlyTypes: ["ticket"],
  });
  document.workflows.push(rule);
  return document;
}

const TICKETS = ticketDocument();
const HOOKS = `let source;
export async function initialize(data) { source = data.source; }
export async function load(url, context, next) {
  if (url.endsWith('/browser-engine/knowledge/workflows.json')) return {format: 'json', source, shortCircuit: true};
  return next(url, context);
}`;
register(`data:text/javascript,${encodeURIComponent(HOOKS)}`, {
  data: { source: JSON.stringify(TICKETS) },
});

const knowledge = await import("../../integrations/browser-engine/src/workflow-knowledge.mjs");
const { CAPTURE } = await import("../../integrations/browser-engine/src/dom-observation.mjs");
const { INSPECT } = await import("../../integrations/browser-engine/src/inspection.mjs");
const { ENTITY_TABLE } = await import("../../integrations/browser-engine/src/entity-table.mjs");
const { ROWS } = await import("../../integrations/browser-engine/src/publication-review.mjs");
const publication = await import("../../integrations/browser-engine/src/publication.mjs");
const { SkillStore } = await import("../../integrations/browser-engine/src/learned-skills.mjs");
const { finishBatch } = await import("../../integrations/browser-engine/src/learning-batch.mjs");
const { Service } = await import("../../integrations/browser-engine/src/worker.mjs");
const { browserTest } = await import("./fixture.mjs");

async function installData(f) {
  const path = join(f.dir, "workflows.json");
  writeFileSync(path, JSON.stringify(ticketDocument()));
  const document = knowledge.loadDocument(JSON.parse(readFileSync(path, "utf8")));
  assert.deepEqual(knowledge.DOCUMENT, document);
  const after = JSON.stringify(document);
  for (const source of [CAPTURE, INSPECT, ROWS, ENTITY_TABLE, knowledge.WORKFLOW_RUNTIME])
    assert.ok(source.includes(after));
  await f.page.route("https://tickets.test/**", (r) =>
    r.fulfill({ body: "<main></main>", contentType: "text/html" }),
  );
  await f.page.goto("https://tickets.test/board?workspace=team-one");
  f.req.publicationRoot = join(f.dir, "attempts");
}

browserTest("data only new site grouped rows review and completion", async (f) => {
  await installData(f);
  await f.page.setContent(`<div role=grid>
          <span style="display:contents" data-record="TASK-A:pick"><div><input type=checkbox></div></span>
          <span style="display:contents" data-record="TASK-A:title"><div class=record-title>Ship package</div></span>
          <span style="display:contents" data-record="TASK-A:status"><div>Released</div></span></div>`);
  let snap = await f.snapshot();
  assert.equal(snap.page.tableRows[0].id, "TASK-A");
  assert.equal(snap.page.tableRows[0].type, "ticket");
  await f.execute(snap, [
    { op: "check", selector: snap.page.tableRows[0].selection.selector, checked: true },
  ]);
  assert.equal(await f.page.locator("input:checked").count(), 1);
  await f.page.setContent(`<div role=dialog><div>
          <div><div>Task</div><div><input type=checkbox></div><div>Owner</div><div>Delta</div><div>Problem</div></div>
          <div><div role=cell>Ship package</div><div role=cell><input type=checkbox checked></div><div role=cell>One</div><div role=cell>Ready</div><div role=cell>Clear</div></div>
          </div><button id=commit onclick="window.commits=(window.commits||0)+1">Approve</button></div>`);
  snap = await f.snapshot();
  const items = [{ id: "TASK-A", type: "ticket", name: "Ship package" }];
  await assert.rejects(
    f.execute(snap, [{ op: "press", selector: "#commit", key: "Enter" }]),
    /Use publish/,
  );
  const args = {
    action: "publish",
    revision: (await f.snapshot()).revision,
    selector: "#commit",
    accountId: "team-one",
    expectedItems: items,
  };
  await f.service.handle({ ...f.req, args });
  assert.equal(await f.page.evaluate("window.commits"), 1);
  await assert.rejects(
    f.service.handle({ ...f.req, args: { ...args, revision: (await f.snapshot()).revision } }),
    /already has/,
  );
  await f.page.setContent(
    "<div role=grid><div role=row data-ticket-id=TASK-A><div>Ship package</div><div role=gridcell>Released</div></div></div>",
  );
  let result = await f.service.handle({
    ...f.req,
    args: { action: "publication_status", expectedItems: items },
  });
  assert.equal(result.published, true);
  result = await f.service.handle({
    ...f.req,
    args: { action: "inspect", selector: "[data-ticket-id]" },
  });
  assert.deepEqual(result.page.matches[0].entities, [{ type: "ticket", id: "TASK-A" }]);
});

browserTest("search keys allowed but implicit commit form blocked", async (f) => {
  await installData(f);
  await f.page.setContent(`<div><input id=search aria-label=Search onkeydown="if(event.key==='Enter')window.searched=true">
          <button>Approve</button></div><form><input id=edit aria-label=Edit><button>Approve</button></form>`);
  await f.execute(await f.snapshot(), [{ op: "press", selector: "#search", key: "Enter" }]);
  assert.equal(await f.page.evaluate("window.searched"), true);
  await assert.rejects(
    f.execute(await f.snapshot(), [{ op: "press", selector: "#edit", key: "Enter" }]),
    /Use publish/,
  );
});

browserTest("procedure persists and replays data with fresh observation", async (f) => {
  Object.assign(f.req, { org: "hobby", browserSkillsRoot: join(f.dir, "skills") });
  const html = `<button onclick="document.querySelector('#result').textContent='Opened';window.clicks=(window.clicks||0)+1">Open details</button><p id=result></p>`;
  const steps = [
    { op: "find_click", query: "Open details" },
    { op: "assert", selector: "#result", text: "Opened" },
  ];
  await f.page.setContent(html);
  let snap = await f.snapshot();
  await f.service.handle({
    ...f.req,
    args: { action: "execute", revision: snap.revision, steps, learningBatchId: "first" },
  });
  assert.equal(
    finishBatch({ ...f.req, args: { learningBatchId: "first", runStatus: "completed" } }).adopted,
    1,
  );
  const store = new SkillStore(f.req.browserSkillsRoot);
  const scope = store.scope(f.req, f.page.url());
  const ident = store.list(scope)[0].id;
  assert.deepEqual(store.resolve(scope, ident), steps);
  assert.throws(
    () => store.resolve(store.scope({ ...f.req, org: "other" }, f.page.url()), ident),
    /another page\/profile/,
  );
  await f.service.close();
  f.service = new Service(f.playwright);
  f.req.sid = "codex";
  await f.page.reload();
  await f.page.setContent(html);
  await assert.rejects(
    f.service.handle({
      ...f.req,
      args: { action: "execute", revision: snap.revision, skillId: ident, tabId: f.target },
    }),
    /fresh snapshot/,
  );
  snap = await f.snapshot("codex");
  const result = await f.service.handle({
    ...f.req,
    args: { action: "execute", revision: snap.revision, skillId: ident, learningBatchId: "second" },
  });
  assert.equal(result.learning.status, "reused");
  assert.equal(await f.page.evaluate("window.clicks"), 1);
  await assert.rejects(
    f.service.handle({
      ...f.req,
      args: { action: "execute", revision: (await f.snapshot("codex")).revision, skillId: ident },
    }),
    /already present/,
  );
  assert.equal(await f.page.evaluate("window.clicks"), 1);
  store.failure(scope, ident);
  await assert.rejects(
    f.service.handle({
      ...f.req,
      args: { action: "execute", revision: (await f.snapshot("codex")).revision, skillId: ident },
    }),
    /suspended/,
  );
  assert.equal(await f.page.evaluate("window.clicks"), 1);
});

test("scope and legacy uncertain attempts are preserved", () => {
  const aliases = [
    "https://adsmanager.facebook.com/adsmanager/manage/ads",
    "https://business.facebook.com/adsmanager/manage/ads",
  ];
  const [a, b] = aliases.map((url) => knowledge.ledgerScope(url, knowledge.workflow(url)));
  assert.equal(a, b);
  const item = { id: "same", type: "ticket", name: "One" };
  let root = mkdtempSync(join(tmpdir(), "workflow-knowledge-test-"));
  try {
    publication.reserve(root, "old", "account", [item]);
    assert.throws(
      () => publication.reserve(root, "new", "account", [item], "workflow@https://one.test"),
      /already has/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  root = mkdtempSync(join(tmpdir(), "workflow-knowledge-test-"));
  try {
    publication.reserve(root, "a", "account", [item], "workflow@https://one.test");
    publication.reserve(root, "b", "account", [item], "workflow@https://two.test");
    assert.throws(
      () => publication.reserve(root, "c", "account", [item], "workflow@https://one.test"),
      /already has/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
