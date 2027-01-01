import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { Script, createContext } from "node:vm";
import { buildUi as build } from "../support/ui.mjs";
import { cleanup, makeWorkspaceHost } from "./fixture-host.mjs";

async function adapter(backend) {
  const out = await build({
    stdin: {
      contents: `
        import { setOrganizations } from "./desktop-ui/src/lib/orgs";
        import { readWorkspace } from "./desktop-ui/src/lib/host-workspace";
        globalThis.adapter = { setOrganizations, readWorkspace };
      `,
      resolveDir: process.cwd(),
      loader: "ts",
    },
    alias: { "@": resolve("desktop-ui/src") },
    bundle: true,
    write: false,
    format: "iife",
    logLevel: "error",
    loader: { ".css": "empty" },
  });
  const window = { __TAURI_INTERNALS__: { invoke: (cmd, args) => backend.invoke(cmd, args) } };
  const context = createContext({ window, crypto, console, setTimeout, clearTimeout });
  context.globalThis = context;
  new Script(out.outputFiles[0].text).runInContext(context);
  return context.adapter;
}

const RECORDED_AT = Date.UTC(2026, 0, 5) / 1000;

test("only the latest request is shown and repeated commands stay distinct", async (t) => {
  const backend = await makeWorkspaceHost(t);
  const act = (request) => backend.invoke("workspace_mutate", { request });
  const { id: project } = await act({
    kind: "connectProject",
    org: "personal",
    path: backend.root,
  });
  const { id: thread } = await act({ kind: "newThread", space: project, title: "Report" });
  const db = new DatabaseSync(join(backend.root, "workspace.sqlite3"));
  cleanup(t, () => db.close());
  const add = db.prepare(
    `INSERT INTO run_activities(thread_id,request,text,detail,at) VALUES(?,?,?,?,${RECORDED_AT})`,
  );
  add.run(thread, "r1", "Read package.json", '{"path":"package.json"}');
  add.run(thread, "r1", "Ran tests", "48 passed");
  const { setOrganizations, readWorkspace } = await adapter(backend);
  setOrganizations([{ id: "personal", name: "Personal" }], "personal");
  const first = await readWorkspace({ details: { [thread]: null } });
  const detail = first.details.find((d) => d.id === thread);
  assert.deepEqual(
    detail.metadata.activities.map((a) => [a.text, a.detail]),
    [
      ["Read package.json", '{"path":"package.json"}'],
      ["Ran tests", "48 passed"],
    ],
  );
  const unchanged = await readWorkspace({ epoch: first.epoch, details: { [thread]: 1 } });
  assert.equal(unchanged.details.length, 0);
  for (const [running, detail] of [
    ["실행 중", "first"],
    ["t2e:command:start", "second"],
  ]) {
    add.run(thread, "r2", "check", running);
    add.run(thread, "r2", "check", detail);
  }
  add.run(thread, "r2", "Opened a pull request", "#12");
  const next = await readWorkspace({ epoch: first.epoch, details: { [thread]: 1 } });
  assert.deepEqual(
    next.details[0].metadata.activities.map((a) => a.detail),
    ["first", "second", "#12"],
  );
  assert.equal(
    db.prepare("SELECT count(*) AS n FROM run_activities WHERE request='r1'").get().n,
    2,
  );
});
