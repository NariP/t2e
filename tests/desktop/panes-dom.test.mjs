import assert from "node:assert/strict";
import test from "node:test";
import { buildDesktop, mountDesktop } from "./dom-fixture.mjs";
import { makeWorkspaceHost } from "./fixture-host.mjs";
test("a second pane opens alongside the first, dragging a conversation moves its tab and command-W closes just the focused tab", async (t) => {
  const host = await makeWorkspaceHost(t);
  await host.invoke("write_profile_section", {
    section: "onboarding",
    value: { runner: "codex", language: "en", guideFinished: true },
  });
  const ids = {};
  for (const title of ["Plan", "Review", "Notes"])
    ids[title] = (
      await host.invoke("workspace_mutate", {
        request: { kind: "newThread", space: "today", title },
      })
    ).id;
  const view = mountDesktop(await buildDesktop(), host);
  t.after(view.close);
  await view.click("Plan");
  await view.field("Message", "Draft in Plan");
  await view.field("Conversation to open beside", ids.Review);
  await view.click("Open beside");
  const panels = () => [...view.doc.querySelectorAll("[data-conversation-pane]")];
  await view.find(
    () => panels().length === 2 && panels()[1].querySelector("textarea"),
    "second active conversation",
  );
  const drafts = () =>
    panels().map(
      (p) =>
        [...p.querySelectorAll("label")].find((l) => l.firstChild?.textContent === "Message")
          ?.control.value,
    );
  assert.deepEqual(drafts(), ["Draft in Plan", ""]);
  await view.field("Left pane width", "65");
  assert.equal(
    view.doc.querySelector("[data-split]").style.getPropertyValue("--first-pane"),
    "65%",
  );
  const dt = new Map();
  const transfer = {
    get types() {
      return [...dt.keys()];
    },
    setData: (k, v) => dt.set(k, v),
    getData: (k) => dt.get(k) ?? "",
  };
  const drag = (node, type) => {
    const e = new view.doc.defaultView.Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(e, "dataTransfer", { value: transfer });
    node.dispatchEvent(e);
  };
  drag(await view.button("Notes"), "dragstart");
  drag(panels()[1], "drop");
  await view.find(
    () => panels()[1].querySelector('[role="tab"][aria-selected="true"]')?.textContent === "Notes",
    "dragged tab",
  );
  panels()[1]
    .querySelector('[role="tab"][aria-selected="true"]')
    .dispatchEvent(
      new view.doc.defaultView.KeyboardEvent("keydown", {
        key: "w",
        metaKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
  await view.find(
    () =>
      panels()[1]?.querySelector('[role="tab"][aria-selected="true"]')?.textContent === "Review",
    "previous tab after close",
  );
  assert.equal(drafts()[0], "Draft in Plan");
  assert.equal(
    (
      await host.invoke("workspace_query", {
        request: { kind: "threads", space: "today", search: "", archived: false },
      })
    ).length,
    3,
  );
});
