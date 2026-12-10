import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { isPanel } from "../../src/features/workbench/panels.ts";
import { slashCommands } from "../../src/features/workspace/slash.ts";
import { buildDesktop, mountDesktop } from "./dom-fixture.mjs";
import { makeWorkspaceHost } from "./fixture-host.mjs";

test("composer command picker opens inherited product actions without asking a model", async (t) => {
  const code = await buildDesktop();
  const host = await makeWorkspaceHost(t);
  const repo = join(host.root, "slash-fixture");
  await mkdir(repo);
  const seeded = mountDesktop(code, host);
  t.after(seeded.close);
  await seeded.click("Workspace");
  await seeded.click("Connect folder");
  await seeded.field("Folder path", repo);
  await seeded.click("Save");
  await seeded.button("slash-fixture");
  await seeded.click("New conversation");
  await seeded.field("Name", "Commands");
  await seeded.click("Save");
  await seeded.find(() => seeded.doc.querySelector("textarea:not(:disabled)"), "thread");
  seeded.close();
  const routes = {
    browser: "browser",
    chrome: "browser",
    gmail: "artifacts?open=gmail",
    usage: "usage",
    status: "usage",
    "remote-control": "remote",
    agents: "jobs",
    routines: "jobs",
    settings: "settings",
    connectors: "artifacts",
    inbox: "inbox",
    storage: "storage",
  };
  const addons = ["weather", "youtube", "media", "polish", "create", "deployments", "simulator"];
  const views = {
    help: (v) =>
      v.doc.querySelector('[aria-label="Slash commands"]')?.querySelectorAll("button").length ===
      38,
    skills: (v) => v.doc.querySelector('[aria-label="Installed skills"]'),
    mcp: (v) => v.doc.body.textContent.includes("MCP"),
    new: (v) => [...v.doc.querySelectorAll("label")].some((el) => el.textContent.trim() === "Name"),
    projects: (v) => v.doc.activeElement?.dataset.shortcut === "projects",
    rename: (v) => v.doc.querySelector("textarea")?.value === "/rename ",
    changes: (v) =>
      v.doc.querySelector('[data-shortcut="changes"]')?.getAttribute("aria-expanded") === "true",
    artifacts: (v) =>
      v.doc.querySelector('[data-shortcut="artifacts"]')?.getAttribute("aria-expanded") === "true",
    model: (v) => v.doc.activeElement?.dataset.shortcut === "model",
    effort: (v) => v.doc.activeElement?.dataset.shortcut === "effort",
    terminal: (v) =>
      [...v.doc.querySelectorAll("button")].some(
        (el) =>
          el.textContent === "Terminal and servers" && el.getAttribute("aria-expanded") === "true",
      ),
    todo: (v) =>
      v.doc.body.textContent.includes("New task") ||
      [...v.doc.querySelectorAll("button")].some(
        (el) =>
          el.textContent === "Journal and tasks" && el.getAttribute("aria-expanded") === "true",
      ),
    journal: (v) =>
      [...v.doc.querySelectorAll("button")].some(
        (el) =>
          el.textContent === "Journal and tasks" && el.getAttribute("aria-expanded") === "true",
      ),
    key: (v) => v.doc.querySelector('input[type="password"]'),
    memory: (v) => v.doc.body.textContent.includes("No saved memories."),
    resume: (v) => v.doc.body.textContent.includes("Resume conversation"),
    review: (v) => v.doc.body.textContent.includes("Mutual review"),
  };
  for (const name of [
    ...Object.keys(routes),
    ...addons,
    ...Object.keys(views),
    "attach",
    "compact",
  ]) {
    await t.test(`/${name}`, async (t) => {
      const calls = [];
      const backend = {
        invoke: async (command, args) => {
          calls.push(command);
          if (command === "workspace_run" && name !== "compact")
            throw new Error("Unexpected runner call");
          return host.invoke(command, args);
        },
      };
      const v = mountDesktop(code, backend, { path: "/#workspace" });
      t.after(v.close);
      await v.click("slash-fixture");
      await v.click("Commands");
      await v.field("Message", "/");
      const option = slashCommands.find((c) => c.name === name);
      const button = await v.button(`/${name} · ${option.en}`);
      let choseFile = false;
      v.doc.querySelector('[data-shortcut="attach"]')?.addEventListener("click", () => {
        choseFile = true;
      });
      button.click();
      await v.find(
        () =>
          isPanel(name) && !["compact", "review", "resume", "rename", "memory"].includes(name)
            ? v.doc.querySelector(`[role="tabpanel"][data-panel="${name}"]`)
            : routes[name]
              ? v.doc.location.hash === `#${routes[name]}`
              : addons.includes(name)
                ? v.doc.location.hash === "#artifacts" &&
                  v.doc.querySelector("output")?.textContent.includes("Install")
                : name === "compact"
                  ? calls.includes("workspace_run")
                  : name === "attach"
                    ? choseFile
                    : views[name](v),
        name,
      );
      assert.equal(calls.includes("workspace_run"), name === "compact");
    });
  }
});
