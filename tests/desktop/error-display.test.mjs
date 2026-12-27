import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import test from "node:test";
import { bindConnector } from "../../desktop-ui/src/features/organizations/connector-policy.ts";
import { emptyDirectory, saveAccount } from "../../desktop-ui/src/features/organizations/policy.ts";
import { uiClock } from "../support/ui-clock.mjs";
import { buildUi as build } from "../support/ui.mjs";
import { openConversation, seedConversation } from "./addon-helpers.mjs";
import { openApp } from "./app.mjs";
import { mountDesktop } from "./dom-fixture.mjs";

const RAW_SYNC =
  "Error: sync_external_session failed: ENOENT: no such file or directory, open '/Users/someone/.claude/projects/7f3c2a1b.jsonl' token=ghp_abcdefghijklmnop1234";
const frame = (view) =>
  new Promise((resolve) => view.doc.defaultView.requestAnimationFrame(resolve));
async function settledRender(view, request) {
  await request;
  await frame(view);
  await frame(view);
}
const toasts = (doc, type) => [
  ...doc.querySelectorAll(`[data-sonner-toast]${type ? `[data-type="${type}"]` : ""}`),
];

test("a failed external conversation refresh shows one error toast in plain words that stays until closed and is not raised again for the same cause", async (t) => {
  const clock = uiClock({ dates: true });
  let syncs = 0;
  let failure = RAW_SYNC;
  let lastSync = Promise.resolve();
  let linked = "";
  const withRemote = (rows) => {
    for (const row of rows?.sessions ?? []) if (row.id === linked) row.remoteId = "remote-7";
  };
  const app = await openApp(t, {
    language: "ko",
    configureWindow: clock.attach,
    commands: {
      workspace_query: async (args, forward) => {
        const out = await forward();
        if (args?.request?.kind === "rendererIndex") withRemote(out?.rows ?? out);
        return out;
      },
      sync_external_session: () => {
        syncs++;
        const failed = Promise.reject(failure);
        lastSync = failed.catch(() => {});
        return failed;
      },
    },
  });
  linked = (
    await seedConversation(app, {
      title: "Imported chat",
      text: "Summarize",
      answer: "Done",
      path: join(app.root, "imported"),
    })
  ).id;
  const view = await app.restart();
  view.doc.documentElement.lang = "ko";
  await openConversation(view, "Imported chat");
  const [toast] = await view.find(() => {
    const found = toasts(view.doc, "error");
    return found.length ? found : null;
  }, "the background failure toast");
  const title = toast.querySelector("[data-title]").textContent;
  assert.equal(title, "외부 대화를 갱신하지 못했어요. 대상이 옮겨졌거나 지워졌는지 확인해 주세요.");
  const detail = toast.querySelector("details");
  assert.equal(detail.querySelector("summary").textContent, "자세히");
  const raw = detail.querySelector("pre").textContent;
  assert.match(raw, /~\/\.claude\/projects/);
  for (const hidden of ["/Users/someone", "ghp_abcdefghijklmnop1234", "Error:"])
    assert.ok(!raw.includes(hidden), `${hidden} in ${raw}`);
  for (const hidden of ["sync_external_session", "Error", "/Users/", "7f3c2a1b"])
    assert.ok(!title.includes(hidden), `${hidden} in ${title}`);
  const first = syncs;
  await clock.advance(3200);
  view.doc.defaultView.dispatchEvent(new view.doc.defaultView.Event("focus"));
  await view.find(() => syncs > first, "a second refresh attempt");
  await settledRender(view, lastSync);
  await clock.advance(1500);
  assert.equal(toasts(view.doc, "error").length, 1, "the same cause stays a single toast");
  assert.ok(toast.isConnected, "the error toast is still shown after more than four seconds");
  toast.querySelector("[data-close-button]").click();
  await view.find(() => toasts(view.doc, "error").length === 0, "the closed toast leaves");
  const second = syncs;
  await clock.advance(3200);
  view.doc.defaultView.dispatchEvent(new view.doc.defaultView.Event("focus"));
  await view.find(() => syncs > second, "a third refresh attempt");
  await settledRender(view, lastSync);
  assert.equal(toasts(view.doc, "error").length, 0, "a closed cause is not raised again");
  for (failure of ["t2e:external:unlinked", RAW_SYNC]) {
    const before = syncs;
    await clock.advance(3200);
    view.doc.defaultView.dispatchEvent(new view.doc.defaultView.Event("focus"));
    await view.find(() => syncs > before, "another refresh attempt");
    await settledRender(view, lastSync);
    await clock.advance(1500);
    assert.equal(toasts(view.doc, "error").length, failure === RAW_SYNC ? 1 : 0);
  }
  assert.equal(toasts(view.doc, "success").length, 0);
});

test("a failed run is told in one closable toast, with no box fixed over the conversation", async (t) => {
  const app = await openApp(t, { language: "ko" });
  const thread = await seedConversation(app, {
    title: "Render chat",
    text: "Render",
    answer: "Done",
    path: join(app.root, "render"),
  });
  const view = await app.restart();
  view.doc.documentElement.lang = "ko";
  await openConversation(view, "Render chat");
  view.emit("t2e:run-error", {
    thread: thread.id,
    request: "fixture-run",
    reason: "Runner returned an empty reply.",
  });
  const [toast] = await view.find(() => {
    const found = toasts(view.doc, "error");
    return found.length ? found : null;
  }, "the run failure toast");
  assert.match(toast.querySelector("[data-title]").textContent, /^대화 작업을 마치지 못했어요\./);
  assert.equal(view.doc.querySelectorAll(".error-line").length, 0);
  toast.querySelector("[data-close-button]").click();
  await view.find(() => toasts(view.doc, "error").length === 0, "the closed toast leaves");
});

const fixture = build({
  stdin: {
    contents: `
    import { createRoot } from "react-dom/client";
    import { Toaster, appToast, notify } from "./desktop-ui/src/components/ui/toast";
    import { ConnectorKeySettings } from "./desktop-ui/src/features/organizations/ConnectorKeySettings";
    import { ScreenFallback } from "./desktop-ui/src/components/ui/error-line";
    import { err } from "./desktop-ui/src/lib/error-text";
    function Fragile() {
      if (window.broken) throw new TypeError("Cannot read properties of undefined (reading 'rows')");
      return <p>Screen ready</p>;
    }
    function Fixture() {
      if (location.hash === "#screen")
        return <ScreenFallback failed={{ ko: "화면을 그리지 못했어요.", en: "Couldn't draw this screen." }}><Fragile/></ScreenFallback>;
      return <>
        <ConnectorKeySettings connectorId="mail-connector" org="personal" origin="https://mail.example.invalid"/>
        <button type="button" onClick={() => notify("Request deleted.")}>Confirm</button>
        <button type="button" onClick={() => appToast.info("Synced workspace.")}>Toast Info</button>
        <button type="button" onClick={() => appToast.warning("Rate limit near.")}>Toast Warning</button>
        <button type="button" onClick={() => appToast.error("Could not save.", { detail: err({ code: "offline", detail: "ECONNREFUSED" }, "Save failed.").error.detail })}>Toast Error</button>
        <Toaster/>
      </>;
    }
    createRoot(document.getElementById("root")).render(<Fixture/>);
  `,
    loader: "tsx",
    resolveDir: process.cwd(),
  },
  alias: { "@": resolve("desktop-ui/src") },
  bundle: true,
  write: false,
  format: "iife",
  jsx: "automatic",
  logLevel: "error",
  loader: { ".css": "empty" },
  define: { "process.env.NODE_ENV": '"production"', "import.meta.env.MODE": '"test"' },
}).then((result) => result.outputFiles[0].text);

function directory() {
  const ref = {
    connectorId: "mail-connector",
    org: "personal",
    origin: "https://mail.example.invalid",
  };
  const s = saveAccount(emptyDirectory(), {
    id: "first",
    owner: "personal",
    scope: ["personal"],
    label: "Mail",
    service: "mail",
  });
  return bindConnector(s, ref, "mail", "first");
}

test("a failed connector credential change is told next to the form in plain words and never as a success toast", async (t) => {
  const saved = directory();
  const clock = uiClock();
  const profile = {
    async invoke(command, args) {
      if (command === "read_profile_section")
        return args.section === "organizations" ? saved : null;
      if (command === "write_profile_section")
        throw "Error: write_profile_section failed: EACCES: permission denied, open '/Users/someone/Library/t2e/profile.json'";
      return null;
    },
  };
  const ui = mountDesktop(await fixture, profile, {
    configureWindow: clock.attach,
    language: "en",
  });
  t.after(ui.close);
  await ui.click("Connector credentials");
  await ui.click("Disconnect credentials");
  const alert = await ui.find(() => ui.doc.querySelector('[role="alert"]'), "the inline failure");
  assert.equal(
    alert.textContent,
    "Couldn't change the connector credentials. Check the file access permissions.",
  );
  assert.ok(alert.closest("form"), "the failure is shown inside the form it belongs to");
  assert.ok(!ui.doc.body.textContent.includes("/Users/someone"));
  const detail = alert.parentElement.querySelector("details");
  assert.equal(detail.open, false, "the raw cause stays folded under its disclosure");
  assert.match(detail.querySelector("pre").textContent, /^write_profile_section failed: EACCES/);
  assert.ok(
    ui.doc.body.textContent.includes("Disconnect credentials"),
    "the action can be retried",
  );
  assert.equal(toasts(ui.doc, "success").length, 0);
  await ui.click("Confirm");
  await ui.find(() => toasts(ui.doc, "success").length === 1, "the success confirmation");
  await clock.advance(3900);
  assert.equal(toasts(ui.doc, "success").length, 1, "the confirmation is still shown before 4s");
  await clock.advance(700);
  await ui.find(() => toasts(ui.doc, "success").length === 0, "the confirmation leaves after 4s");
});

test("a screen that cannot be drawn says what failed in place and draws again on retry", async (t) => {
  const code = await fixture;
  const ui = mountDesktop(code, { invoke: async () => null }, { path: "/#screen", language: "en" });
  t.after(ui.close);
  ui.doc.defaultView.broken = true;
  ui.doc.defaultView.console.error = () => {};
  const alert = await ui.find(() => ui.doc.querySelector('[role="alert"]'), "the screen failure");
  assert.equal(alert.textContent, "Couldn't draw this screen. Try again in a moment.");
  assert.ok(!ui.doc.body.textContent.includes("TypeError"));
  ui.doc.defaultView.broken = false;
  await ui.click("Try again");
  await ui.find(() => ui.doc.body.textContent.includes("Screen ready"), "the redrawn screen");
  assert.ok(!ui.doc.querySelector('[role="alert"]'));
});

test("appToast renders info, warning, and error toasts with masked details", async (t) => {
  const ui = mountDesktop(await fixture, { invoke: async () => null });
  t.after(ui.close);
  await ui.click("Toast Info");
  await ui.find(() => toasts(ui.doc, "info").length === 1, "info toast");
  await ui.click("Toast Warning");
  await ui.find(() => toasts(ui.doc, "warning").length === 1, "warning toast");
  await ui.click("Toast Error");
  const [errorToast] = await ui.find(
    () => (toasts(ui.doc, "error").length ? toasts(ui.doc, "error") : null),
    "error toast",
  );
  assert.match(errorToast.textContent, /Could not save\./);
  assert.match(errorToast.textContent, /ECONNREFUSED/);
});
