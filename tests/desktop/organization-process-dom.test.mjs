import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { buildDesktop, mountDesktop } from "./dom-fixture.mjs";
import { makeWorkspaceHost } from "./fixture-host.mjs";

test("project chat previews its dev recipe and shares one local terminal with reviewed assistant commands", async (t) => {
  const host = await makeWorkspaceHost(t);
  const repo = join(host.root, "tools-project");
  await mkdir(repo);
  await writeFile(
    join(repo, "package.json"),
    JSON.stringify({ name: "fixture", scripts: { dev: "node demo.cjs" } }),
  );
  await writeFile(
    join(repo, "demo.cjs"),
    "console.log('local development fixture');setInterval(()=>{},60000);",
  );
  const { id: project } = await host.invoke("workspace_mutate", {
    request: { kind: "connectProject", path: repo, org: "personal" },
  });
  const { id } = await host.invoke("workspace_mutate", {
    request: { kind: "newThread", space: project, title: "Tools" },
  });
  await host.invoke("workspace_mutate", {
    request: {
      kind: "localExchange",
      id,
      text: "Show current directory",
      answer: "```sh\nprintf 'fixture=%s\\n' \"$PWD\"\n```",
    },
  });
  const view = mountDesktop(await buildDesktop(), host);
  t.after(() => view.close());
  await view.click("Workspace");
  await view.click("tools-project");
  await view.click("Tools");
  await view.click("Review terminal command");
  assert.equal(
    host.calls.filter((c) => c.command === "project_process" && c.args.action.op === "input")
      .length,
    0,
  );
  await view.click("Run in shared terminal");
  await view.find(
    () =>
      view.doc
        .querySelector("pre[aria-label='Terminal output']")
        ?.textContent.includes(`fixture=${repo.replace(/^\/var\//, "/private/var/")}`),
    "shared PTY stdout",
  );
  await view.click("Add output to message");
  assert.ok(view.doc.querySelector("textarea").value.includes("fixture="));
  await view.field("Message", "start dev server");
  await view.click("Send");
  await view.button("Start dev");
  assert.equal(
    host.calls.filter(
      (c) =>
        c.command === "project_process" &&
        c.args.action.op === "start" &&
        c.args.action.slot === "dev",
    ).length,
    0,
  );
  await view.click("Start dev");
  await view.find(
    () => view.doc.body.textContent.includes("local development fixture"),
    "local process output",
  );
  await view.click("Terminal and servers");
  await view.click("Terminal and servers");
  await view.button("Stop dev");
  await view.click("Stop dev");
  await view.click("Clear dev");
  await view.find(
    () => !view.doc.body.textContent.includes("local development fixture"),
    "cleared server",
  );
});
test("project terminal injects an explicitly selected scoped key, masks output, and offers no other organization keys", async (t) => {
  const host = await makeWorkspaceHost(t);
  const repo = join(host.root, "scoped-terminal");
  await mkdir(repo);
  const personal = crypto.randomUUID();
  const blocked = crypto.randomUUID();
  const account = (id, org, label) => ({
    id,
    owner: org,
    scope: [org],
    label,
    service: "fixture",
    kind: "api-key",
    archived: false,
  });
  await host.invoke("write_profile_section", {
    section: "organizations",
    value: {
      organizations: [
        { id: "personal", name: "Personal", color: "#112233" },
        { id: "other", name: "Other", color: "#224466" },
      ],
      accounts: [
        account(personal, "personal", "REPORT_KEY"),
        account(blocked, "other", "HIDDEN_KEY"),
      ],
      current: "personal",
      defaults: [],
    },
  });
  await host.invoke("store_key", { id: personal, value: "synthetic-masked-material" });
  const project = await host.invoke("workspace_mutate", {
    request: { kind: "connectProject", path: repo, org: "personal" },
  });
  const thread = await host.invoke("workspace_mutate", {
    request: { kind: "newThread", space: project.id, title: "Reporting" },
  });
  const view = mountDesktop(await buildDesktop(), host);
  t.after(() => view.close());
  await view.click("Workspace");
  await view.click("scoped-terminal");
  await view.click("Reporting");
  await view.click("Terminal and servers");
  await view.click("Choose terminal keys");
  const row = await view.find(
    () => [...view.doc.querySelectorAll("label")].find((l) => l.textContent.includes("REPORT_KEY")),
    "permitted key",
  );
  row.querySelector("input").click();
  assert.equal(view.doc.body.textContent.includes("HIDDEN_KEY"), false);
  await view.click("Open terminal with selected keys");
  await view.field(
    "Terminal input",
    'printf "value=%s other=%s\\n" "$REPORT_KEY" "${HIDDEN_KEY:-unset}"',
  );
  await view.click("Send to terminal");
  await view.find(
    () =>
      view.doc
        .querySelector("pre[aria-label='Terminal output']")
        ?.textContent.includes("value=[REDACTED] other=unset"),
    "redacted terminal output",
  );
  assert.equal(view.doc.body.textContent.includes("synthetic-masked-material"), false);
  await assert.rejects(
    host.invoke("project_process", {
      thread: thread.id,
      action: { op: "start", slot: "dev", keys: [{ id: blocked, name: "EXAMPLE_KEY" }] },
    }),
  );
  await view.click("Stop terminal");
});
