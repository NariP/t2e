import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { buildDesktop, mountDesktop } from "./dom-fixture.mjs";
import { makeWorkspaceHost } from "./fixture-host.mjs";

test("the rail opens Projects directly and keeps its conversations separate from Today and Bots", async (t) => {
  const host = await makeWorkspaceHost(t);
  const repo = join(host.root, "design-system");
  await mkdir(repo);
  const ui = mountDesktop(await buildDesktop(), host, { path: "/#jobs" });
  t.after(ui.close);
  const nav = await ui.find(
    () => ui.doc.querySelector('nav[aria-label="Main navigation"]'),
    "main navigation",
  );
  const destination = (name) => nav.querySelector(`button[aria-label="${name}"]`);
  for (const name of ["Today", "Projects", "Bots"]) assert.ok(destination(name), name);
  destination("Projects").click();
  await ui.find(
    () => ui.doc.location.hash === "#projects" && ui.doc.querySelector(".project-workspace"),
    "project workspace",
  );
  assert.equal(ui.doc.querySelector(".today-welcome"), null);
  await ui.click("Connect folder");
  await ui.field("Folder path", repo);
  await ui.click("Save");
  await ui.find(
    () => ui.doc.querySelector(".work-project-heading")?.textContent.includes("design-system"),
    "connected project",
  );
  await ui.click("New conversation");
  await ui.field("Name", "Release notes");
  await ui.click("Save");
  await ui.find(
    () =>
      ui.doc
        .querySelector('[role="tab"][aria-selected="true"]')
        ?.textContent.includes("Release notes"),
    "project conversation",
  );
  destination("Bots").click();
  await ui.button("Create bot");
  assert.equal(
    ui.doc.querySelector(".work-project-heading")?.textContent.includes("design-system") ?? false,
    false,
  );
  destination("Today").click();
  await ui.find(() => ui.doc.querySelector(".today-welcome"), "today welcome");
  destination("Projects").click();
  await ui.find(
    () => ui.doc.querySelector(".work-project-heading")?.textContent.includes("design-system"),
    "project after navigating back",
  );
  await ui.button("Release notes");
});

test("Today accepts the first message directly and sends it only once", async (t) => {
  const host = await makeWorkspaceHost(t);
  const ui = mountDesktop(await buildDesktop(), host, { path: "/#today" });
  t.after(ui.close);
  await ui.field("Message", "Review the local notes");
  await ui.click("Send");
  await ui.find(() => host.calls.some((c) => c.command === "workspace_run"), "mocked local run");
  assert.equal(host.calls.filter((c) => c.args.request?.kind === "newThread").length, 1);
  assert.equal(host.calls.filter((c) => c.command === "workspace_run").length, 1);
});

test("the original secondary destinations are reachable through More without a conversation", async (t) => {
  const host = await makeWorkspaceHost(t);
  const ui = mountDesktop(await buildDesktop(), host, { path: "/#projects" });
  t.after(ui.close);
  const menu = await ui.find(() => ui.doc.querySelector(".rail-overflow"), "More");
  for (const [name, route] of [
    ["Journal and to-dos", "journal"],
    ["Deployments", "deployments"],
    ["Routines", "routines"],
    ["Skills", "skills"],
    ["Creative", "creative"],
    ["Accounts and vault", "vault"],
    ["Connectors", "connectors"],
  ]) {
    menu.open = true;
    const item = menu.querySelector(`button[aria-label="${name}"]`);
    assert.ok(item, name);
    item.click();
    await ui.find(() => ui.doc.querySelector(`main.page-${route}`), route);
    assert.equal(menu.open, false);
  }
});

test("Projects and Bots use the original navigation, empty views and brand assets", async (t) => {
  const host = await makeWorkspaceHost(t);
  const ui = mountDesktop(await buildDesktop(), host, { path: "/#projects" });
  t.after(ui.close);
  const nav = await ui.find(() => ui.doc.querySelector(".project-navigator"), "project navigator");
  assert.ok(
    !nav.querySelector("select"),
    "the project navigator contains an organization dropdown",
  );
  assert.equal(
    ui.doc.querySelector(".brand-compact")?.getAttribute("src"),
    "/brand/t2e-icon-128.webp",
  );
  assert.equal(ui.doc.querySelector(".brand-lockup")?.getAttribute("src"), "/brand/t2e-logo.webp");
  assert.ok(nav.querySelector("label.project-nav-search input"));
  assert.ok(nav.querySelector("footer button"));
  assert.ok(ui.doc.querySelector(".project-panes .desk-pane .project-tab-empty"));
  await ui.click("Bots");
  await ui.find(() => ui.doc.querySelector(".bot-navigator-body"), "bot roster");
  assert.equal(ui.doc.querySelector(".project-navigator select"), null);
  assert.equal(ui.doc.querySelector(".bot-navigator-body .project-nav-search"), null);
  assert.ok(ui.doc.querySelector(".bots-shell-content .bots-manage-overview .bot-howto"));
});

test("the original header tools and quick finder are reachable from Projects", async (t) => {
  const host = await makeWorkspaceHost(t);
  const ui = mountDesktop(await buildDesktop(), host, { path: "/#projects" });
  t.after(ui.close);
  await ui.find(() => ui.doc.querySelector(".project-navigator"), "projects");
  const header = ui.doc.querySelector(".topbar-right");
  for (const name of ["Music player", "Keep Mac awake", "More screen tools"]) {
    assert.ok(header.querySelector(`button[aria-label="${name}"]`), name);
  }
  ui.doc.dispatchEvent(
    new ui.doc.defaultView.KeyboardEvent("keydown", { key: "k", metaKey: true, bubbles: true }),
  );
  const input = await ui.find(() => ui.doc.querySelector(".search-dialog input"), "search input");
  const win = ui.doc.defaultView;
  Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value").set.call(
    input,
    "Routines",
  );
  input.dispatchEvent(new win.Event("input", { bubbles: true }));
  await ui.find(
    () => input.closest("dialog").querySelectorAll(".search-results button").length === 1,
    "filtered screens",
  );
  const result = await ui.find(
    () => input.closest("dialog").querySelector(".search-results button"),
    "search result",
  );
  assert.equal(result.textContent, "Routines");
  result.click();
  await ui.find(() => ui.doc.location.hash === "#routines", "routines route");
  assert.equal(ui.doc.querySelector(".search-dialog"), null);
});

test("original Projects and Bots add buttons and the Today badge match the source UI", async (t) => {
  const bridge = await makeWorkspaceHost(t);
  let count = 13;
  const ui = mountDesktop(
    await buildDesktop(),
    {
      ...bridge,
      invoke(command, args) {
        if (command === "inbox_action" && args.request.kind === "summary")
          return Promise.resolve(
            count ? [{ id: 1, bucket: "important", title: "Notification", count }] : [],
          );
        return bridge.invoke(command, args);
      },
    },
    { path: "/#projects" },
  );
  t.after(ui.close);
  const badge = () => ui.doc.querySelector('.nav-item[aria-label="Today"] .important-notice-badge');
  await ui.find(() => badge()?.textContent === "13", "13 unread notifications");
  count = 101;
  ui.doc.defaultView.dispatchEvent(
    new ui.doc.defaultView.CustomEvent("t2e:notice-change", { detail: "personal" }),
  );
  await ui.find(() => badge()?.textContent === "99+", "capped unread count");
  count = 0;
  ui.doc.defaultView.dispatchEvent(
    new ui.doc.defaultView.CustomEvent("t2e:notice-change", { detail: "personal" }),
  );
  await ui.find(() => !badge(), "empty unread count hidden");
  await ui.click("Add project");
  const dialog = await ui.find(() => ui.doc.querySelector("dialog[open]"), "project tag dialog");
  assert.ok(dialog.textContent.includes("Choose a tag"));
  assert.equal(ui.doc.querySelector(".workspace-form"), null);
  await ui.click("Close");
  await ui.click("Bots");
  await ui.click("Create bot");
  await ui.find(() => ui.doc.querySelector(".bot-howto"), "bot creation guide");
  assert.equal(ui.doc.querySelector(".workspace-form"), null);
});
