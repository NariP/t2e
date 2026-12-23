import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import { renderComponent } from "../../tests/support/ui.mjs";

type Toggle = { id: string; expected: boolean; enabled: boolean };
const project = { id: "p", name: "Notes", org: "personal", path: "/work" };
const definition = (name: string, extra = {}) => ({
  name,
  spaceId: "p",
  prompt: "Check the build",
  options: { runner: "claude", model: "", effort: null },
  whenBusy: "skip",
  trigger: { kind: "interval", minutes: 30, anchor: 1893542400 },
  ...extra,
});

async function panel(t: TestContext, { canEdit = true, language = "ko" } = {}) {
  const host = { enabled: true, toggles: [] as Toggle[], answer: async () => {} };
  const rows = () => [
    {
      id: "r",
      enabled: host.enabled,
      nextAt: 1893542400,
      last: { state: "skipped_precheck", sessionId: null },
      spec: definition("Morning check", { precheck: { command: "true", timeoutSecs: 15 } }),
    },
  ];
  const view = await renderComponent(t, {
    setup: `
      import { RoutinesPanel } from "./components/routines-panel";
      import { setDisplayLanguage } from "./lib/error-text";
      import { readWorkspace } from "./lib/host-workspace";
      import { setOrganizations } from "./lib/orgs";
      import { workspaceStore } from "./lib/workspace-store";
      window.isTauri = true;
      window.setDisplayLanguage = setDisplayLanguage;
      setDisplayLanguage(${JSON.stringify(language)});
      setOrganizations([{ id: "personal", name: "Personal" }]);
      workspaceStore.setState({
        data: { projects: [${JSON.stringify(project)}], sessions: [], bots: [] },
        error: "",
      });
      window.owners = readWorkspace({ details: {} });
    `,
    component: `<RoutinesPanel org="personal" canEdit={${canEdit}} onProject={() => {}} />`,
    invoke: async (command: string, args: { action: Toggle & { kind: string } }) => {
      if (command === "plugin:event|listen") return 1;
      if (command === "workspace_query")
        return { revision: "1", rows: { projects: [project], bots: [], sessions: [] } };
      if (command !== "routines_control") return null;
      if (args.action.kind === "compareToggle") {
        const { id, expected, enabled } = args.action;
        host.toggles.push({ id, expected, enabled });
        await host.answer();
        host.enabled = enabled;
      }
      return rows();
    },
  });
  const w = view.doc.defaultView;
  await w.owners;
  const card = (await view.find(
    () => view.doc.querySelector(".routine-list [role=switch]")?.closest("article"),
    "routine",
  )) as HTMLElement;
  const toggle = () => card.querySelector("[role=switch]") as HTMLButtonElement;
  const press = () => w.flush(async () => toggle().click());
  const isOn = () => toggle().getAttribute("aria-checked") === "true";
  return { view, w, host, card, toggle, press, isOn };
}

test("the routine screen follows the display language and changes while it is open", async (t) => {
  const { view, w, card } = await panel(t);
  const internal = /[a-z]_[a-z]|whenBusy|precheck|agent/;
  assert.match(
    card.textContent ?? "",
    /바쁘면 건너뛰기.*30분마다 · .* · 사전 점검.*사전 점검에서 건너뜀/,
  );
  assert.doesNotMatch(card.textContent ?? "", internal);
  await w.flush(async () => w.setDisplayLanguage("en"));
  assert.match(
    card.textContent ?? "",
    /Every 30 min · .* · Checks first.*Skipped by the pre-check/,
  );
  assert.doesNotMatch(view.doc.body.textContent, /[가-힣]/);
  await view.user.click(view.screen.getByRole("button", { name: "Edit" }));
  const dialog = await view.screen.findByRole("dialog");
  assert.doesNotMatch(dialog.textContent ?? "", /[가-힣]/);
  assert.doesNotMatch(dialog.textContent ?? "", /whenBusy|\(skip\)|precheck/);
});

test("the switch on a routine shows the new state at once and saves it", async (t) => {
  const { host, press, isOn, toggle, view } = await panel(t);
  const saved = Promise.withResolvers<void>();
  host.answer = () => saved.promise;
  assert.equal(toggle().getAttribute("aria-label"), "Morning check 예약");
  assert.ok(isOn());
  await press();
  assert.ok(!isOn(), "off before the host answers");
  assert.deepEqual(host.toggles, [{ id: "r", expected: true, enabled: false }]);
  await view.doc.defaultView.flush(async () => saved.resolve());
  assert.ok(!isOn());
  await press();
  assert.ok(isOn());
  assert.deepEqual(host.toggles.at(-1), { id: "r", expected: false, enabled: true });
});

test("a routine that could not be switched goes back and says so on that routine", async (t) => {
  const { host, card, press, isOn, toggle } = await panel(t);
  host.answer = async () => {
    throw new Error("Routine changed");
  };
  await press();
  assert.ok(isOn(), "back to the saved state");
  assert.ok(!toggle().disabled, "can be pressed again");
  assert.match(card.querySelector('[role="alert"]')?.textContent ?? "", /루틴을 바꾸지 못했어요/);
  host.answer = async () => {};
  await press();
  assert.ok(!isOn());
  assert.ok(!card.querySelector('[role="alert"]'), "the message leaves once it works");
});

test("a view-only device sees whether a routine is on but cannot change it", async (t) => {
  const { host, press, isOn, toggle } = await panel(t, { canEdit: false });
  assert.ok(isOn());
  assert.ok(toggle().disabled);
  await press();
  assert.deepEqual(host.toggles, []);
});
