import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import {
  act,
  conversationApp,
  dom,
  folder,
  ledger,
  problems,
  until,
} from "./conversation-helpers.mjs";

const boundary = (app) => ledger(app, "fixture-boundary-calls.jsonl");

test("a link in a reply opens in the organization's Chrome, ⌘-click opens it in the built-in browser, and src/app.ts:3 opens the file in the code view", async (t) => {
  const app = await conversationApp(t);
  const path = await folder(app, "sample-app", {
    "src/app.ts": "const first = 1;\nconst second = 2;\nexport const third = first + second;\n",
  });
  execFileSync("git", ["init", "-q"], { cwd: path });
  await act(app, { kind: "connectProject", org: "company", path });
  await writeFile(
    join(app.root, "fixture-replies.json"),
    JSON.stringify({
      "Where is the sum?":
        "See [the guide](https://docs.example.invalid/guide) and `src/app.ts:3`.",
    }),
  );
  const view = await app.restart();
  const ui = dom(view);
  await ui.openProjects();
  await ui.click("sample-app");
  await ui.send("Where is the sum?");
  const link = await until(
    () => ui.all("a").find((a) => a.textContent === "the guide"),
    "link in the reply",
  );
  link.dispatchEvent(new ui.w.MouseEvent("click", { bubbles: true, cancelable: true }));
  const external = await until(
    async () => (await boundary(app)).find((row) => row.command === "chrome_open_url"),
    "opened in Chrome",
  );
  assert.deepEqual(external.args, {
    organizationId: "company",
    url: "https://docs.example.invalid/guide",
  });
  link.dispatchEvent(
    new ui.w.MouseEvent("click", { bubbles: true, cancelable: true, metaKey: true }),
  );
  await until(
    () =>
      [...(view.doc.getElementById("workbench-panel")?.querySelectorAll("input") ?? [])].some(
        (input) => input.value === "https://docs.example.invalid/guide",
      ),
    "opened in the built-in browser panel",
  );
  assert.equal((await boundary(app)).filter((row) => row.command === "chrome_open_url").length, 1);

  const ref = await until(
    () => ui.all("button.file-ref").find((b) => b.textContent === "src/app.ts:3"),
    "file reference",
  );
  ref.click();
  await until(
    () =>
      view.doc
        .getElementById("workbench-panel")
        ?.textContent.includes("export const third = first + second;"),
    "file shown in the code view",
  );
  assert.deepEqual(problems(app), []);
});
