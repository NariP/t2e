import assert from "node:assert/strict";
import { resolve } from "node:path";
import { type TestContext, test } from "node:test";
import { mountDesktop } from "../../tests/desktop/dom-fixture.mjs";
import { buildUi as build, computedStyles, renderComponent } from "../../tests/support/ui.mjs";
import { addOrganization, emptyDirectory } from "../src/features/organizations/policy.ts";

const src = resolve(import.meta.dirname, "../src");

test("settings rows use full-width flex layout inside grouped cards without section dividers", async (t) => {
  const style = await computedStyles(
    t,
    '<div class="settings-panel"><section class="settings-section"></section><section class="settings-section"><div class="settings-card"><div class="settings-row"><span>Label</span></div></div></section></div>',
    resolve(src, "utility-pages.css"),
  );
  assert.equal(style(".settings-row").display, "flex");
  assert.equal(style(".settings-row").justifyContent, "space-between");
  assert.equal(style(".settings-section + .settings-section").borderTopWidth, "0px");
  const selectStyle = await computedStyles(
    t,
    '<div class="settings-panel"><div class="settings-row"><button class="select-trigger">Pick</button></div></div>',
    resolve(src, "components/ui/select.css"),
  );
  assert.notEqual(selectStyle(".select-trigger").width, "100%");
});

test("model tier cells reset the dashboard borders and header background", async (t) => {
  const style = await computedStyles(
    t,
    '<table class="model-tier-table"><thead><tr><th>Title</th></tr></thead><tbody><tr><td>Item</td></tr></tbody></table>',
    resolve(src, "utility-pages.css"),
  );
  for (const selector of ["th", "td"]) {
    assert.equal(style(selector).borderTopWidth, "0px");
    assert.equal(style(selector).backgroundColor, "rgba(0, 0, 0, 0)");
  }
});

async function bundleButton() {
  const result = await build({
    stdin: {
      resolveDir: src,
      loader: "tsx",
      contents: `
        import { act } from "react";
        import { createRoot } from "react-dom/client";
        import { ReleaseButton } from "./components/release-button";
        window.IS_REACT_ACT_ENVIRONMENT = true;
        const root = createRoot(document.getElementById("root"));
        window.ready = act(async () => root.render(<ReleaseButton />));
        window.install = () => act(async () => document.querySelector("button").click());
      `,
    },
    alias: { "@": src },
    bundle: true,
    loader: { ".css": "empty" },
    write: false,
    jsx: "automatic",
    define: { "process.env.NODE_ENV": '"development"' },
  });
  return result.outputFiles[0].text;
}

let source: Promise<string> | undefined;

async function renderButton(t: TestContext, status: string | Error) {
  source ??= bundleButton();
  const calls: [string, string?][] = [];
  const view = mountDesktop(
    await source,
    {
      async invoke(command: string, args: { version?: string }) {
        if (command === "read_profile_section") return { language: "ko" };
        calls.push([command, args?.version]);
        if (command === "release_status") {
          if (status instanceof Error) throw status;
          return status;
        }
        if (command === "release_install") {
          throw new Error("설치에 실패했어요.");
        }
        throw new Error(`Unexpected command ${command}`);
      },
    },
    { events: true },
  );
  t.after(() => view.close());
  await view.doc.defaultView.ready;
  assert.deepEqual(calls, [["release_status", undefined]]);
  return { doc: view.doc, calls };
}

test("a rejected background release check renders no alert or update button", async (t) => {
  const { doc } = await renderButton(t, new Error("offline"));
  assert.equal(doc.querySelector('[role="alert"]')?.textContent, undefined);
  assert.ok(!doc.querySelector("button"));
});

test("a rejected update install shows an alert only after clicking the button", async (t) => {
  const { doc, calls } = await renderButton(t, "0.2.0");
  assert.equal(doc.querySelector("button")?.textContent, "v0.2.0으로 업데이트");
  assert.ok(!doc.querySelector('[role="alert"]'));
  await doc.defaultView.install();
  assert.deepEqual(calls, [
    ["release_status", undefined],
    ["release_install", "0.2.0"],
  ]);
  assert.ok(doc.querySelector('[role="alert"]')?.textContent.trim());
});

test("the sidebar overflow menu ends with a page, not a separator", async (t) => {
  const view = await renderComponent(t, {
    language: "en",
    setup: `
      import App from "./App";
      import { setOrganizations } from "./lib/orgs";
      setOrganizations([{ id: "personal", name: "Personal" }]);
    `,
    component: "<App />",
    invoke: async (command: string) => {
      if (command === "plugin:event|listen") return 1;
      if (command === "workspace_query") return { revision: "1", rows: {} };
      if (command === "artifact_library") return [];
      return null;
    },
  });
  const more = view.screen.getByRole("button", { name: "More" });
  await view.doc.defaultView.flush(() => view.user.click(more));
  const menu = await view.screen.findByRole("menu");
  const roles = Array.from(menu.children, (entry) => entry.getAttribute("role"));
  assert.ok(roles.length > 0);
  assert.equal(roles.at(-1), "menuitem");
});

test("chat-progress preserves inline-flex over output[data-inline]", async (t) => {
  const style = await computedStyles(
    t,
    '<output class="chat-progress" data-inline>Working</output>',
    resolve(src, "components/chat-progress.css"),
  );
  assert.equal(style("output").display, "inline-flex");
  assert.equal(style("output").gap, "6px");
});

test("today content holds the chat column and reply-thinking fills it", async (t) => {
  const style = await computedStyles(
    t,
    '<div class="today-workspace"><div class="today-content"><output class="reply-thinking">Working</output></div></div>',
    resolve(src, "components/today-workspace.css"),
  );
  assert.equal(style(".today-content").maxWidth, "calc(var(--chat-width) + 80px)");
  assert.equal(style("output").maxWidth, "none");
});

test("notice tooltips and action menus are drawn on the popover surface and highlight items with the accent tokens", async (t) => {
  const style = await computedStyles(
    t,
    '<div class="notice-brand-tooltip"></div><div class="notice-action-menu"><div data-highlighted></div></div>',
    resolve(src, "components/notice-service.css"),
  );
  for (const selector of [".notice-brand-tooltip", ".notice-action-menu"]) {
    assert.equal(style(selector).background, "var(--popover)", selector);
    assert.equal(style(selector).color, "var(--popover-foreground)", selector);
  }
  const item = style(".notice-action-menu [data-highlighted]");
  assert.equal(item.background, "var(--accent)");
  assert.equal(item.color, "var(--accent-foreground)");
});

test("the cloud release stage box sits on the muted surface token rather than a text color", async (t) => {
  const style = await computedStyles(
    t,
    '<div class="release-stage"></div>',
    resolve(src, "components/cloud-releases.css"),
  );
  assert.equal(style(".release-stage").background, "var(--muted)");
});

type Reply = (args: Record<string, unknown>) => unknown;
const directory = () => {
  const dir = addOrganization(emptyDirectory(), "work", "Work");
  dir.current = "personal";
  return dir;
};
const noRunner = { installed: false, activeProfileId: "", profiles: [] };
const runners = {
  nodeFound: true,
  providers: {
    claude: {
      installed: true,
      activeProfileId: "home",
      profiles: [
        {
          id: "home",
          runner: "claude",
          label: "Home",
          accountHint: "home@example.test",
          orgId: null,
          isActive: true,
          connected: true,
        },
      ],
    },
    codex: noRunner,
    gemini: noRunner,
  },
};
const noWorkers: Reply = (args) => {
  const request = (args.action as { request: { kind: string } }).request;
  if (request.kind === "discoverHosts") return { hosts: [] };
  if (request.kind === "locations") return [];
  return { addons: [], results: [], jobs: [] };
};

async function settingsScreen(
  t: TestContext,
  setup: string,
  component: string,
  replies: Record<string, Reply>,
  ready: string,
) {
  const view = await renderComponent(t, {
    language: "en",
    setup: `
      import { setOrganizations } from "./lib/orgs";
      setOrganizations([{ id: "personal", name: "Personal" }, { id: "work", name: "Work" }]);
      ${setup}
    `,
    component,
    invoke: async (command: string, args: Record<string, unknown>) => {
      if (command === "plugin:event|listen") return 1;
      if (command === "read_profile_section")
        return args.section === "organizations" ? directory() : null;
      const reply = replies[command];
      return reply ? reply(args ?? {}) : null;
    },
  });
  await view.find(() => view.doc.body.textContent?.includes(ready), ready);
  const count = (selector: string) => view.doc.querySelectorAll(selector).length;
  return { ...view, count };
}

test("settings cards never stack bottom and top dividers between adjacent rows", async (t) => {
  const chrome = await settingsScreen(
    t,
    `import { LinkProfiles } from "./components/link-profiles";`,
    "<LinkProfiles />",
    {
      chrome_link_settings: () => ({
        profiles: [{ org: "personal", profileId: "one", paused: false, label: "Profile 1" }],
        defaultProfile: null,
        organizations: {},
      }),
    },
    "1 connected",
  );
  assert.ok(chrome.count(".settings-card > .rounded-t-xl") > 0);
  assert.equal(chrome.count(".settings-card > .rounded-t-xl.border-b"), 0);

  const server = await settingsScreen(
    t,
    `import { ServerSettings } from "./components/server-settings";`,
    "<ServerSettings />",
    {
      jobs_control: noWorkers,
      connector_catalog: () => [],
      vault_accounts: () => [],
      artifact_library: () => [],
    },
    "Cloud server (optional)",
  );
  const form = server.screen.getByRole("form", { name: "Connect cloud server" });
  assert.ok(!form.classList.contains("divide-y"));
  const submit = server.screen.getByRole("button", { name: "Connect cloud server" });
  assert.ok(submit.parentElement?.classList.contains("border-t"));

  const agents = await settingsScreen(
    t,
    `import { AgentProviderSettings } from "./components/agent-provider-settings";`,
    `<AgentProviderSettings onChangeModel={() => {}} models={{
      claude: { model: "opus", effort: "" },
      codex: { model: "", effort: "" },
      gemini: { model: "", effort: "" },
    }} />`,
    {
      runner_profiles_status: () => runners,
      model_catalog: () => [{ id: "opus", name: "Opus", description: "", efforts: ["high"] }],
    },
    "Isolated profiles",
  );
  assert.ok(agents.count(".settings-row") > 0);
  assert.equal(agents.count(".settings-row.border-t"), 0);

  const addons = await settingsScreen(
    t,
    `import { AddonsManager } from "./features/addons/AddonsManager";`,
    "<AddonsManager />",
    { artifact_library: () => [], artifact_market: () => ({ packages: [] }) },
    "No add-ons or connectors listed yet.",
  );
  assert.ok(addons.count(".settings-row") > 0);
  assert.equal(addons.count(".settings-row.border-t"), 0);
  assert.equal(addons.count(".settings-card > ul"), 0);

  const codex = await settingsScreen(
    t,
    `import { RunnerProfilesSection } from "./components/runner-profiles-section";`,
    `<RunnerProfilesSection provider="codex" />`,
    { runner_profiles_status: () => runners },
    "Could not find the Codex CLI on this Mac. Install the CLI to sign in.",
  );
  assert.equal(codex.count("ul"), 0);
});
