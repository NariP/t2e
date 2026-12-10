import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildFixtureBinary, host } from "./fixture-host.mjs";

import test from "node:test";
import { mountDesktop as app, buildDesktop } from "./dom-fixture.mjs";

test("built desktop workspace preserves projects, conversations, feedback and drafts across profile restarts", async (t) => {
  const tmp = await mkdtemp(join(tmpdir(), "t2e-desktop-dom-"));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const binary = buildFixtureBinary("workspace-fixture");
  const code = await buildDesktop();
  const profile = await mkdtemp(join(tmp, "profile-a-"));
  const project = await mkdtemp(join(tmp, "work-folder-"));
  await writeFile(join(profile, "fixture-marker"), "synthetic");
  await writeFile(join(project, "retained.txt"), "keep");
  const backend = host(binary, profile);
  t.after(backend.close);
  const view = app(code, backend);
  t.after(view.close);
  await view.click("Codex");
  await view.click("English");
  await view.click("Workspace");
  await view.click("Connect folder");
  await view.field("Folder path", project);
  await view.click("Save");
  const name = project.split("/").pop();
  await view.button(name);
  await view.click("New conversation");
  await view.field("Name", "Version review");
  await view.click("Save");
  await view.find(() => view.doc.querySelector("textarea:not(:disabled)"), "chat input");
  await view.field("Message", "Why did the build change?");
  await view.click("Send");
  await view.find(
    () =>
      [...view.doc.querySelectorAll("article")].some((e) =>
        e.textContent.includes("Local runner response"),
      ),
    "runner reply",
  );
  await view.click("Like");
  await view.field("Feedback (optional)", "Actionable");
  await view.click("Save feedback");
  await view.find(
    () =>
      [...view.doc.querySelectorAll("button")].some(
        (b) => b.textContent === "Like" && b.getAttribute("aria-pressed") === "true",
      ),
    "feedback",
  );
  await view.field("Message", "Draft for tomorrow");
  await view.click("Today");
  await view.find(
    () =>
      backend.calls.some(
        (c) => c.args.request?.kind === "draft" && c.args.request.text === "Draft for tomorrow",
      ),
    "draft flush",
  );
  view.close();
  const next = app(code, backend);
  t.after(next.close);
  await next.click("Projects");
  await next.click(name);
  await next.click("Version review");
  await next.find(
    () => next.doc.querySelector("textarea")?.value === "Draft for tomorrow",
    "restored draft",
  );
  await next.click("Archive");
  await next.click("Confirm");
  await next.click("Archived");
  await next.click("Version review");
  await next.click("Delete");
  await next.click("Confirm");
  await next.find(() => !next.doc.body.textContent.includes("Version review"), "archived deletion");
  await next.click("Disconnect folder");
  await next.click("Confirm");
  await next.find(() => !next.doc.body.textContent.includes(name), "disconnect");
  const { readFile } = await import("node:fs/promises");
  assert.equal(await readFile(join(project, "retained.txt"), "utf8"), "keep");
  assert.equal(backend.calls.filter((row) => row.command === "workspace_run").length, 1);
  next.close();
  const blank = await mkdtemp(join(tmp, "profile-b-"));
  await writeFile(join(blank, "fixture-marker"), "synthetic");
  const another = host(binary, blank);
  t.after(another.close);
  const empty = app(code, another);
  t.after(empty.close);
  await empty.button("Codex");
  assert.equal(await another.invoke("read_profile_section", { section: "onboarding" }), null);
  assert.deepEqual(await another.invoke("workspace_query", { request: { kind: "projects" } }), []);
  empty.close();
});
