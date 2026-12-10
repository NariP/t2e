import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { buildDesktop, mountDesktop } from "../desktop/dom-fixture.mjs";
import { buildFixtureBinary, cleanupProfile, host } from "../desktop/fixture-host.mjs";

test("imported project links its moved generated file and original conversation only after an explicit folder choice", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "t2e-project-backup-"));
  const own = cleanupProfile(t, dir);
  const backup = join(dir, "legacy");
  const profile = join(dir, "profile");
  const original = join(dir, "previous");
  const moved = join(dir, "selected");
  for (const d of [backup, profile, original, moved]) await mkdir(d);
  for (const d of [profile, backup]) await writeFile(join(d, "fixture-marker"), "synthetic");
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+c18sAAAAASUVORK5CYII=",
    "base64",
  );
  await writeFile(join(original, "unselected.png"), png);
  await mkdir(join(moved, "outputs"));
  await writeFile(join(moved, "outputs", "render.png"), png);
  const job = "164a0b63-b7e3-4a05-8a51-77dd85656789";
  const url = "https://cdn.example.test/poster";
  const sha = (v) => createHash("sha256").update(v).digest("hex");
  const filename = `${sha(url)}.png`;
  const generated = join(backup, "generated", "hobby", job);
  await mkdir(generated, { recursive: true });
  await writeFile(join(generated, filename), png);
  await writeFile(
    join(backup, "app-api-jobs.json"),
    JSON.stringify([
      {
        id: job,
        org: "hobby",
        localOutputs: [
          {
            url,
            path: join("/previous/generated", filename),
            size: png.length,
            sha256: sha(png),
            mime: "image/png",
          },
        ],
      },
    ]),
  );
  await writeFile(
    join(backup, "app-task-queue.json"),
    JSON.stringify([{ id: job, kind: "media_generation", scope: "s1" }]),
  );
  const file = join(backup, "workspace.sqlite");
  const legacy = new DatabaseSync(file);
  legacy.exec("CREATE TABLE workspace_entities(kind TEXT,id TEXT,body TEXT,PRIMARY KEY(kind,id))");
  const insert = legacy.prepare("INSERT INTO workspace_entities VALUES(?,?,?)");
  for (const [type, key, body] of [
    ["project", "p1", { id: "p1", name: "Campaign", path: original, org: "hobby" }],
    ["session", "s1", { id: "s1", projectId: "p1", title: "Poster review" }],
    ["message", "s1/0000000000", { id: "m1", role: "assistant", text: "The poster is ready." }],
  ])
    insert.run(type, key, JSON.stringify(body));
  legacy.close();
  await writeFile(join(backup, "extra-settings.json"), "{}");
  const before = await readFile(file);
  const binary = buildFixtureBinary("maintenance-fixture");
  let backend = own(host(binary, profile));
  let choice = null;
  const app = await buildDesktop();
  const mount = () =>
    mountDesktop(app, {
      invoke: (c, args) =>
        c === "workspace_pick_folder"
          ? Promise.resolve(choice)
          : c === "onboarding_connect"
            ? Promise.resolve()
            : backend.invoke(c, args),
    });
  let ui = mount();
  ui.doc.defaultView.HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute("open", "");
  };
  ui.doc.defaultView.URL.createObjectURL = () => "blob:fixture/render";
  ui.doc.defaultView.URL.revokeObjectURL = () => {};
  t.after(() => ui.close());
  await ui.click("Codex");
  await ui.click("English");
  await ui.click("Import a backup");
  await ui.click("Copy workspace data");
  await ui.find(() => ui.doc.body.textContent.includes("New items copied"), "import result");
  await ui.click("Workspace");
  await ui.click("Connect folder");
  await ui.click("Reconnect Campaign");
  const query = (kind) =>
    backend.invoke("workspace_query", {
      request: { kind, ...(kind === "importedProjects" ? { org: "personal" } : {}) },
    });
  const [{ id }] = await query("importedProjects");
  assert.deepEqual(await query("projects"), []);
  await assert.rejects(backend.invoke("output_list", { project: id }), /not connected/iu);
  choice = moved;
  await ui.click("Reconnect Campaign");
  await ui.click("Project results");
  const thumb = await ui.find(
    () => ui.doc.querySelector('.project-results img[alt="outputs/render.png"]'),
    "reconnected output",
  );
  thumb.closest("button").click();
  await ui.find(
    () => ui.doc.querySelector('dialog[open] img[alt="outputs/render.png"]'),
    "reconnected original material",
  );
  const [result] = await backend.invoke("output_list", { project: id });
  assert.equal(result.name, "outputs/render.png");
  assert.deepEqual(
    Buffer.from(await backend.invoke("output_chunk", { project: id, item: result, index: 0 })),
    png,
  );
  assert.equal((await query("projects"))[0].id, id);
  assert.deepEqual(await readFile(file), before);
  ui.close();
  await backend.close();
  backend = own(host(binary, profile));
  ui = mount();
  await ui.click("Workspace");
  await ui.click("Campaign");
  await ui.click("Poster review");
  await ui.find(
    () => ui.doc.body.textContent.includes("The poster is ready."),
    "original project conversation",
  );
  const originalArchive = await ui.find(
    () => ui.doc.querySelector('ul[aria-label="Attachments"]')?.textContent.includes(filename),
    "imported generated attachment",
  );
  assert.ok(originalArchive);
  const [thread] = await backend.invoke("workspace_query", {
    request: { kind: "threads", space: id, search: "", archived: false },
  });
  assert.deepEqual(
    Buffer.from(
      await backend.invoke("media_chunk", { thread: thread.id, digest: sha(png), index: 0 }),
    ),
    png,
  );
  assert.deepEqual(await query("importedProjects"), []);
  await ui.click("Connections");
  await ui.click("Last import report");
  const report = await ui.find(
    () => ui.doc.querySelector('[aria-label="Last import report"]'),
    "reopened report",
  );
  await ui.find(
    () =>
      report.textContent.includes("extra-settings.json") &&
      report.textContent.includes("source backup"),
    "item and recovery instructions",
  );
  assert.deepEqual(
    [...report.querySelector('tr[data-kind="generated"]').querySelectorAll("td")].map(
      (cell) => cell.textContent,
    ),
    ["1", "1", "0"],
  );
  (
    await ui.find(
      () => ui.doc.querySelector('button[aria-label="View session IDs"]:enabled'),
      "View session IDs",
    )
  ).click();
  const links = await ui.find(
    () => ui.doc.querySelector('[aria-label="Imported ID history"] tbody tr'),
    "source and destination IDs",
  );
  assert.deepEqual(
    [...links.querySelectorAll("td")].map((cell) => cell.textContent),
    ["s1", thread.id],
  );
  (
    await ui.find(
      () => ui.doc.querySelector('button[aria-label="View generated IDs"]:enabled'),
      "View generated IDs",
    )
  ).click();
  await ui.find(() => {
    const cells = ui.doc.querySelectorAll('[aria-label="Imported ID history"] tbody td');
    return (
      cells[0]?.textContent === `hobby/${job}/${filename}` &&
      cells[1]?.textContent === `${thread.id}/${sha(png)}`
    );
  }, "generation ID and addressable media digest");
});
