import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { buildDesktop, mountDesktop } from "./dom-fixture.mjs";
import { makeWorkspaceHost } from "./fixture-host.mjs";
test("project and user skills can be created, edited, disabled and restored from chat", async (t) => {
  const host = await makeWorkspaceHost(t);
  const repo = join(host.root, "skill-fixture");
  await mkdir(repo);
  const ui = mountDesktop(await buildDesktop(), host);
  t.after(ui.close);
  await ui.click("Workspace");
  await ui.click("Connect folder");
  await ui.field("Folder path", repo);
  await ui.click("Save");
  await ui.button("skill-fixture");
  await ui.click("New conversation");
  await ui.field("Name", "Edit skills");
  await ui.click("Save");
  await ui.field("Message", "/skills");
  await ui.click("/skills · Installed skills");
  for (const scope of ["Project", "User"]) {
    await ui.click("New skill");
    await ui.field("Skill scope", scope);
    await ui.field("Skill folder", "daily-notes");
    await ui.field("Skill document", "---\nname: daily-notes\ndescription: Write notes\n---\nOne.");
    await ui.click("Create skill");
    await ui.button(`${scope} · daily-notes`);
  }
  await ui.click("Project · daily-notes");
  await ui.field("Skill document", "---\nname: daily-notes\ndescription: Write notes\n---\nTwo.");
  await ui.click("Save skill");
  await ui.click("Project · daily-notes");
  await ui.click("Disable skill");
  await ui.click("Project · daily-notes (disabled)");
  const runner = host.calls.find((c) => c.command === "runner_skills").args.runner;
  const rel = { codex: ".agents", claude: ".claude", gemini: ".gemini" }[runner];
  assert.match(
    await readFile(join(repo, rel, "skills/daily-notes/SKILL.disabled.md"), "utf8"),
    /Two\./,
  );
  assert.match(
    await readFile(join(host.root, "runner-home", rel, "skills/daily-notes/SKILL.md"), "utf8"),
    /One\./,
  );
  await ui.click("Enable skill");
  await ui.button("Project · daily-notes");
  assert.match(await readFile(join(repo, rel, "skills/daily-notes/SKILL.md"), "utf8"), /Two\./);
});
