import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { buildDesktop, mountDesktop } from "./dom-fixture.mjs";
import { makeWorkspaceHost } from "./fixture-host.mjs";
test("assistant links require a destination and a file reference opens its exact line in a connected project", async (t) => {
  const host = await makeWorkspaceHost(t);
  const repo = join(host.root, "code-references");
  await mkdir(join(repo, "src"), { recursive: true });
  await writeFile(join(repo, "src", "a.ts"), "one\ntwo\nthree\n");
  const { id: space } = await host.invoke("workspace_mutate", {
    request: { kind: "connectProject", org: "personal", path: repo },
  });
  const { id } = await host.invoke("workspace_mutate", {
    request: { kind: "newThread", space, title: "Read code" },
  });
  await host.invoke("workspace_mutate", {
    request: {
      kind: "localExchange",
      id,
      text: "Which line?",
      answer:
        "See src/a.ts:2 or https://example.invalid/docs. Ignore ../private.ts:1 and https://no:password@example.invalid.",
    },
  });
  const opened = [];
  const view = mountDesktop(await buildDesktop(), {
    invoke: (cmd, args) => {
      if (cmd === "chrome_open_url") {
        opened.push(structuredClone(args));
        return Promise.resolve(null);
      }
      return host.invoke(cmd, args);
    },
  });
  t.after(() => view.close());
  await view.click("Workspace");
  await view.click("code-references");
  await view.click("Read code");
  await view.click("src/a.ts:2");
  await view.find(() => view.doc.querySelector("mark")?.textContent === "two", "target line");
  assert.ok(
    !Array.from(view.doc.querySelectorAll("button")).some(
      (b) => b.textContent.includes("private.ts") || b.textContent.includes("password"),
    ),
  );
  await view.click("https://example.invalid/docs");
  await view.button("Open in Chrome");
  assert.equal(host.calls.filter((c) => c.command === "chrome_open_url").length, 0);
  await view.click("Open in Chrome");
  assert.deepEqual(opened, [
    { organizationId: "personal", profileId: null, url: "https://example.invalid/docs" },
  ]);
  await view.click("Open in built-in browser");
  await view.find(
    () =>
      [...view.doc.querySelectorAll("input")].some(
        (e) => e.value === "https://example.invalid/docs",
      ),
    "requested tab",
  );
});
