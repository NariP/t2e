import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { buildDesktop, mountDesktop } from "./dom-fixture.mjs";
import { makeWorkspaceHost } from "./fixture-host.mjs";

test("two read-only reviewers examine selected changes and the second gets the first review", async (t) => {
  const host = await makeWorkspaceHost(t);
  const repo = join(host.root, "review-fixture");
  await mkdir(repo);
  execFileSync("/usr/bin/git", ["init", "-q", repo], {
    env: { PATH: "/usr/bin:/bin", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
  });
  await writeFile(join(repo, "chosen.txt"), "Synthetic selected patch");
  await writeFile(join(repo, "other.txt"), "UNSELECTED DATA");
  await host.invoke("write_profile_section", {
    section: "onboarding",
    value: { runner: "codex", language: "en", guideFinished: true },
  });
  const { id: project } = await host.invoke("workspace_mutate", {
    request: { kind: "connectProject", org: "personal", path: repo },
  });
  await host.invoke("workspace_mutate", {
    request: { kind: "newThread", space: project, title: "Planning" },
  });
  const view = mountDesktop(await buildDesktop(), host);
  t.after(view.close);
  await view.click("Workspace");
  await view.click("review-fixture");
  await view.click("Planning");
  await view.field("Message", "/review");
  await view.click("Send");
  const choose = await view.find(
    () =>
      [...view.doc.querySelectorAll("label")]
        .find((l) => l.textContent.includes("chosen.txt"))
        ?.querySelector("input"),
    "select change",
  );
  choose.click();
  await view.click("Start read-only reviews");
  await view.find(
    () => view.doc.body.textContent.includes("Codex confirmed the Claude finding"),
    "peer reply",
  );
  assert.equal(await readFile(join(repo, "chosen.txt"), "utf8"), "Synthetic selected patch");
  assert.equal(await readFile(join(repo, "other.txt"), "utf8"), "UNSELECTED DATA");
  const ledger = (await readFile(join(host.root, "review-calls.jsonl"), "utf8"))
    .trim()
    .split("\n")
    .map((v) => JSON.parse(v));
  assert.deepEqual(
    ledger.map((v) => v.runner),
    ["claude", "codex"],
  );
  assert.ok(
    ledger.every(
      (v) =>
        v.readOnly &&
        v.prompt.includes("Synthetic selected patch") &&
        !v.prompt.includes("UNSELECTED DATA"),
    ),
  );
  assert.ok(ledger[1].prompt.includes("Claude finding"));
  const call = host.calls.find((v) => v.command === "workspace_review");
  await host.invoke("workspace_review", call.args);
  assert.equal(
    (await readFile(join(host.root, "review-calls.jsonl"), "utf8")).trim().split("\n").length,
    2,
  );
});
