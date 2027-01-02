import assert from "node:assert/strict";
import test from "node:test";
import { renderComponent } from "../../tests/support/ui.mjs";

async function mount(t, props = {}) {
  const calls = [];
  const items = Array.from({ length: 7 }, (_, index) => ({
    id: 7 - index,
    org: "personal",
    kind: "skill",
    title: `Report ${7 - index}`,
  }));
  const view = await renderComponent(t, {
    language: "en",
    setup: `
      import { TodaySuggestionsSection } from "./components/today-suggestions";
      import { workspaceStore } from "./lib/workspace-store";
      workspaceStore.refresh = async () => {};
      window.events = [];
    `,
    component: `<TodaySuggestionsSection items={${JSON.stringify(items)}} {...${JSON.stringify(props)}}
      onRefresh={() => window.events.push("refresh")} onOpened={(id) => window.events.push(id)} />`,
    invoke: async (command, args) => {
      calls.push([command, structuredClone(args)]);
      if (command === "workspace_mutate") return { id: "created" };
      assert.equal(command, "today_control");
      return null;
    },
  });
  const win = view.doc.defaultView;
  const click = (name) =>
    win.flush(async () => view.screen.getAllByRole("button", { name })[0].click());
  return { ...view, calls, click, events: win.events };
}

test("five newest suggestions expand and collapse", async (t) => {
  const { screen, click } = await mount(t);
  assert.equal(screen.getAllByText(/^Report /).length, 5);
  assert.equal(screen.queryByText("Report 2"), null);
  await click("Show 2 more");
  assert.equal(screen.getAllByText(/^Report /).length, 7);
  await click("Show less");
  assert.equal(screen.getAllByText(/^Report /).length, 5);
});

test("opening reuses Today and reports the selected thread", async (t) => {
  const { calls, events, click } = await mount(t, { sessionId: "existing" });
  await click("Report 7");
  assert.deepEqual(calls, [
    [
      "today_control",
      {
        organization: "all",
        action: {
          kind: "selectSuggestion",
          thread: "existing",
          selector: "#7",
        },
      },
    ],
  ]);
  assert.deepEqual([...events], ["refresh", "existing"]);
});

test("opening without a session creates a Today thread", async (t) => {
  const { calls, events, click } = await mount(t);
  await click("Report 6");
  assert.equal(calls[0][1].request.kind, "submissionThread");
  assert.equal(calls[0][1].request.space, "today");
  assert.equal(calls[1][1].action.thread, "created");
  assert.deepEqual([...events], ["refresh", "created"]);
});

test("hide dismisses by id and refreshes", async (t) => {
  const { calls, events, click } = await mount(t);
  await click("Hide");
  assert.deepEqual(calls, [
    [
      "today_control",
      {
        organization: "all",
        action: {
          kind: "dismissSuggestion",
          id: 7,
        },
      },
    ],
  ]);
  assert.deepEqual([...events], ["refresh"]);
});

test("read-only suggestions have no open or hide actions", async (t) => {
  const { screen } = await mount(t, { readOnly: true });
  assert.ok(screen.getByText("Report 7"));
  assert.equal(screen.queryAllByRole("button").length, 1);
  assert.ok(screen.getByRole("button", { name: "Show 2 more" }));
});
