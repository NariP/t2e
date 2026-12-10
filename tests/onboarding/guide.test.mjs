import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createGuide, runnerChoices } from "../../desktop-ui/src/features/onboarding/model.ts";

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "t2e-guide-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const calls = [];
  const host = {
    async read() {
      try {
        return JSON.parse(await readFile(join(dir, "guide"), "utf8"));
      } catch (error) {
        if (error.code === "ENOENT") return null;
        throw error;
      }
    },
    async write(next) {
      await writeFile(join(dir, "guide"), JSON.stringify(next));
    },
    async login(id) {
      calls.push(["login", id]);
    },
    async candidates() {
      calls.push(["list"]);
      return [
        { id: "Profile 1", name: "Work" },
        { id: "Default", name: "Personal" },
      ];
    },
    async pairStart(org, id) {
      calls.push(["start", org, id]);
      return { code: "123456", expiresInSeconds: 180, packagePath: "/fixture/ext" };
    },
    async pairStatus(org, id) {
      calls.push(["status", org, id]);
      return "disconnected";
    },
    async pairRevoke(org, id) {
      calls.push(["revoke", org, id]);
    },
  };
  return { dir, host, calls, guide: createGuide(host) };
}

test("new app data starts in English with no account and touches no host", async (t) => {
  const { guide, calls } = await fixture(t);
  const state = await guide.load();
  assert.deepEqual(state, { runner: null, language: null, guideFinished: false, chrome: {} });
  await assert.rejects(guide.language("ko"));
  assert.deepEqual(calls, []);
});
test("all official runners wait for successful login before offering language", async (t) => {
  assert.deepEqual(
    runnerChoices.map((x) => x.id),
    ["claude", "codex", "gemini"],
  );
  for (const runner of runnerChoices) {
    const { guide, host, calls } = await fixture(t);
    await guide.connect(runner.id);
    assert.equal((await guide.load()).runner, runner.id);
    await guide.language("ko");
    await guide.finish();
    assert.deepEqual(calls, [["login", runner.id]]);
    assert.deepEqual(await createGuide(host).load(), {
      runner: runner.id,
      language: "ko",
      guideFinished: true,
      chrome: {},
    });
    assert.equal((await (await fixture(t)).guide.load()).runner, null);
  }
});
test("a cancelled or failed login leaves a retryable blank profile", async (t) => {
  const { guide, host } = await fixture(t);
  host.login = async () => {
    throw new Error("Sign-in cancelled");
  };
  await assert.rejects(guide.connect("codex"), /cancelled/);
  assert.equal((await guide.load()).runner, null);
  host.login = async () => {};
  await guide.connect("codex");
  assert.equal((await guide.load()).runner, "codex");
});
test("browser and guide share candidates; listing and cancelling never pair", async (t) => {
  const { guide, calls } = await fixture(t);
  assert.equal((await guide.profiles()).length, 2);
  assert.deepEqual((await guide.load()).chrome, {});
  assert.deepEqual(calls, [["list"]]);
});
test("only a verified pair appears, stays scoped across restart and can be revoked", async (t) => {
  const { guide, host, calls } = await fixture(t);
  const profile = { id: "Profile 1", name: "Work" };
  await guide.connect("codex");
  await guide.language("ko");
  const ticket = await guide.beginPair("studio", profile);
  assert.equal(ticket.code, "123456");
  assert.deepEqual((await guide.load()).chrome, {});
  host.pairStatus = async () => "waiting";
  assert.equal(await guide.verifyPair("studio", profile), "waiting");
  assert.deepEqual((await guide.load()).chrome, {});
  host.pairStatus = async () => "paired";
  assert.equal(await guide.verifyPair("studio", profile), "paired");
  assert.deepEqual((await createGuide(host).load()).chrome, { studio: [profile] });
  await guide.verifyPair("studio", profile);
  assert.equal((await guide.load()).chrome.studio.length, 1);
  await guide.revoke("studio", profile);
  assert.deepEqual((await guide.load()).chrome, {});
  assert.ok(calls.some((c) => c[0] === "revoke"));
});
test("concurrent writes from two views preserve language, completion and devices", async (t) => {
  const { guide, host } = await fixture(t);
  await guide.connect("codex");
  await guide.language("en");
  host.pairStatus = async () => "paired";
  await Promise.all([
    guide.finish(),
    guide.verifyPair("a", { id: "Default", name: "Local" }),
    guide.verifyPair("b", { id: "Profile 1", name: "Work" }),
  ]);
  assert.equal((await guide.load()).guideFinished, true);
  assert.deepEqual(Object.keys((await guide.load()).chrome).sort(), ["a", "b"]);
});
