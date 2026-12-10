import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import {
  conversationApp,
  dom,
  problems,
  projectWith,
  runs,
  until,
} from "./conversation-helpers.mjs";

const block = (spec) => `Here is the form.\n\n\`\`\`t2e-ui\n${JSON.stringify(spec)}\n\`\`\``;
const form = {
  root: "card",
  elements: {
    card: { type: "Card", props: { title: "Release check" }, children: ["table", "owner", "send"] },
    table: {
      type: "Table",
      props: {
        columns: [
          { key: "step", label: "Step" },
          { key: "state", label: "State" },
        ],
        rows: [
          { step: "Build", state: "passed" },
          { step: "Deploy", state: "waiting" },
        ],
      },
    },
    owner: { type: "TextInput", props: { name: "owner", label: "Owner" } },
    send: {
      type: "RequestButton",
      props: { label: "Ask for deploy", prompt: "Deploy the release" },
    },
  },
};
const forbidden = { root: "x", elements: { x: { type: "Script", props: { code: "alert(1)" } } } };

test("a t2e-ui block in a reply draws a card, table and form; its button puts the filled request in the composer for the user to send, and an unknown element is refused", async (t) => {
  const app = await conversationApp(t);
  await projectWith(app);
  await writeFile(
    join(app.root, "fixture-replies.json"),
    JSON.stringify({ "Show the release form": block(form), "Show a script": block(forbidden) }),
  );
  const view = await app.restart();
  const ui = dom(view);
  await ui.openProjects();
  await ui.click("sample-app");
  await ui.send("Show the release form");
  await ui.shows("Release check");
  const table = await until(() => view.doc.querySelector(".work-transcript table"), "table");
  assert.deepEqual(
    [...table.querySelectorAll("tr")].map((tr) => [...tr.children].map((c) => c.textContent)),
    [
      ["Step", "State"],
      ["Build", "passed"],
      ["Deploy", "waiting"],
    ],
  );
  const owner = await until(
    () =>
      ui
        .all(".work-transcript input")
        .find(
          (el) =>
            el.closest("label")?.textContent.includes("Owner") ||
            el.getAttribute("aria-label") === "Owner",
        ),
    "owner field",
  );
  ui.type(owner, "Mina");
  await ui.click("Ask for deploy");
  const box = await ui.composer();
  await until(
    () => box.value === "Deploy the release\n\nOwner: Mina",
    "request copied into the composer",
  );
  assert.equal((await runs(app)).length, 1, "the button does not send by itself");
  ui.key(box, "Enter");
  await until(
    async () => (await runs(app)).some((row) => row.text === "Deploy the release\n\nOwner: Mina"),
    "user sent the request",
  );

  await ui.send("Show a script");
  await until(() => ui.all(".chat-block-error").length === 1, "unknown element refused");
  assert.match(ui.all(".chat-block-error")[0].textContent, /화면 구성을 확인/);
  assert.ok(!ui.text().includes("alert(1)"), "the refused element is not drawn");
  assert.deepEqual(problems(app), []);
});
