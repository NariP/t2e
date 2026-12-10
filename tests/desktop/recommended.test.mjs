import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { buildDesktop, mountDesktop } from "./dom-fixture.mjs";
import { buildFixtureBinary, makeWorkspaceHost } from "./fixture-host.mjs";

test("AC-53 direct installs precede recommendation and the operator publishes only the exact inspected revision to the local release index", async (t) => {
  const h = await makeWorkspaceHost(t);
  const v = mountDesktop(await buildDesktop(), h);
  t.after(v.close);
  const repo = join(h.root, "fixture-private-repository");
  const url = "https://private.example.invalid/sketchbook.git";
  const catalog = join(h.root, "fixture-recommended.json");
  await mkdir(repo);
  await writeFile(join(h.root, "fixture-private-permission"), "allowed");
  const git = (...a) =>
    execFileSync(
      "/usr/bin/git",
      [
        "-C",
        repo,
        "-c",
        "user.name=Reviewer",
        "-c",
        "user.email=reviewer@example.invalid",
        "-c",
        "core.hooksPath=/dev/null",
        "-c",
        "commit.gpgSign=false",
        ...a,
      ],
      {
        env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
        encoding: "utf8",
      },
    ).trim();
  git("init", "--quiet", "--template=");
  async function release(version) {
    await mkdir(join(repo, "views"), { recursive: true });
    await writeFile(
      join(repo, "artifact.json"),
      JSON.stringify({
        schemaVersion: 1,
        kind: "addon",
        packageId: "upcoming",
        name: "Upcoming",
        version,
        panels: [{ id: "show", title: "Community panel", entry: "views/panel.json" }],
      }),
    );
    await writeFile(
      join(repo, "views/panel.json"),
      JSON.stringify({ type: "list", items: ["Community item"] }),
    );
    git("add", ".");
    git("commit", "-qm", version);
    const c = git("rev-parse", "HEAD");
    await writeFile(join(h.root, "fixture-private-revision"), c);
    return c;
  }
  const first = await release("1.0.0");
  await v.click("Library");
  await v.click("Recommended add-ons");
  await v.find(
    () => v.doc.body.textContent.includes("No reviewed releases yet."),
    "empty recommended catalog",
  );
  await v.field("Git repository", url);
  await v.click("Preview Git package");
  await v.find(() => v.doc.body.textContent.includes(first), "Git revision shown");
  await v.click("Install package");
  await v.button("Community panel");
  const tool = buildFixtureBinary("review-market");
  const args = [repo, url, first, catalog];
  const review = JSON.parse(execFileSync(tool, ["preview", ...args], { encoding: "utf8" }));
  assert.ok(review.bundle.manifest.panels.some((p) => p.entry === "views/panel.json"));
  assert.throws(() => execFileSync(tool, ["approve", ...args, "wrong"], { stdio: "ignore" }));
  await release("1.1.0");
  execFileSync(tool, ["approve", ...args, review.reviewId]);
  assert.equal(JSON.parse(await readFile(catalog, "utf8")).packages[0].commit, first);
  await v.click("Recommended add-ons");
  await v.click("Preview Upcoming");
  await v.find(() => v.doc.body.textContent.includes(first), "pinned reviewed release");
  assert.ok(v.doc.body.textContent.includes("v1.0.0"));
  assert.ok(!v.doc.body.textContent.includes("v1.1.0"));
  await v.click("Install package");
  const all = await h.invoke("artifact_library", { request: { op: "list", context: null } });
  assert.equal(all.filter((p) => p.bundle.manifest.packageId === "upcoming").length, 1);
});
