import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { codexStorage } from "../../integrations/agent-bridge/codex-storage.ts";
import { externalSessions } from "../../integrations/agent-bridge/external-sessions.ts";
import { ensureGeminiProxy } from "../../integrations/agent-bridge/gemini-tools.ts";
import { isolatedEnv } from "../support/isolated-env.mjs";
import { spawnGroup } from "../support/processes.mjs";

const bridge = fileURLToPath(new URL("../../integrations/agent-bridge/agent.ts", import.meta.url));
const fake = fileURLToPath(new URL("./fixtures/fake-runner.mjs", import.meta.url));
const roots = [];

after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function makeTmp(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  roots.push(dir);
  return dir;
}

test("codexStorage never symlinks external auth.json or config.toml and links skills safely", () => {
  const root = makeTmp("t2e-codex-iso-");
  const fakeHome = join(root, "home");
  const profileDir = join(root, "runner-profiles/codex/prof_work");
  mkdirSync(join(fakeHome, ".codex/skills/my-skill"), { recursive: true });
  writeFileSync(join(fakeHome, ".codex/auth.json"), JSON.stringify({ token: "external-secret" }));
  writeFileSync(join(fakeHome, ".codex/config.toml"), 'model = "gpt-external"\n');

  const prevHome = process.env.HOME;
  process.env.HOME = fakeHome;
  try {
    assert.throws(() => codexStorage({ codexStorageRoot: join(fakeHome, ".codex") }, process.env));
    const storage = codexStorage(
      { codexStorageRoot: profileDir, runnerProfileDir: profileDir },
      { ...process.env, CODEX_HOME: profileDir },
    );
    assert.equal(storage.env.CODEX_HOME, profileDir);
    assert.equal(existsSync(join(profileDir, "auth.json")), false);
    assert.equal(existsSync(join(profileDir, "config.toml")), false);
    assert.equal(existsSync(join(profileDir, "skills/my-skill")), true);
    assert.equal(lstatSync(join(profileDir, "skills")).isSymbolicLink(), true);
  } finally {
    process.env.HOME = prevHome;
  }
});

test("ensureGeminiProxy writes mcp_config.json inside isolated runnerProfileDir without touching real HOME", () => {
  const root = makeTmp("t2e-gemini-iso-");
  const realHome = join(root, "real-home");
  const profileDir = join(root, "runner-profiles/gemini/prof_work");
  const proxyFile = join(root, "proxy.mjs");
  mkdirSync(realHome, { recursive: true });
  writeFileSync(proxyFile, "// dummy proxy\n");

  const prevHome = process.env.HOME;
  process.env.HOME = realHome;
  try {
    const ok = ensureGeminiProxy({ proxyPath: proxyFile, profileDir });
    assert.equal(ok, true);
    const target = join(profileDir, ".gemini/config/mcp_config.json");
    assert.equal(existsSync(target), true);
    assert.equal(existsSync(join(realHome, ".gemini/config/mcp_config.json")), false);
  } finally {
    process.env.HOME = prevHome;
  }
});

test("agent-bridge injects isolated profile directories into Claude, Codex, and Gemini subprocesses", async (t) => {
  for (const kind of ["claude", "codex", "gemini"]) {
    const root = makeTmp(`t2e-bridge-prof-${kind}-`);
    const home = join(root, "home");
    const work = join(root, "work");
    const log = join(root, "log");
    const bin = join(root, "bin");
    const profDir = join(root, "runner-profiles", kind, "prof_work");
    for (const d of [home, work, log, bin, profDir]) mkdirSync(d, { recursive: true });
    mkdirSync(join(home, ".codex"), { recursive: true });

    const runnerBin = join(bin, kind);
    const inspectEnv = join(root, `inspect-${kind}.mjs`);
    writeFileSync(
      inspectEnv,
      `import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(join(log, "seen-env.json"))}, JSON.stringify({
  HOME: process.env.HOME,
  CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR,
  CODEX_HOME: process.env.CODEX_HOME,
  AGY_CLI_FORCE_FILE_TOKEN_STORAGE: process.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE,
}));
`,
    );
    writeFileSync(
      runnerBin,
      `#!/bin/sh
"${process.execPath}" "${inspectEnv}"
exec "${process.execPath}" "${fake}" ${kind} "$@"
`,
    );
    chmodSync(runnerBin, 0o755);

    const child = spawnGroup(t, process.execPath, [bridge], {
      cwd: work,
      stdio: ["pipe", "pipe", "inherit"],
      env: isolatedEnv({
        home,
        extra: { T2E_PROFILE_ROOT: join(root, "profile"), FAKE_DIR: log, FAKE_MODE: "complete" },
      }),
    });
    const events = [];
    createInterface({ input: child.stdout }).on("line", (line) => events.push(JSON.parse(line)));
    const exited = new Promise((resolve) => child.on("exit", resolve));
    child.stdin.write(
      `${JSON.stringify({
        type: "start",
        provider: kind,
        runnerProfileId: "prof_work",
        runnerProfileDir: profDir,
        runnerProfileDirs: { [kind]: profDir },
        sessionId: `prof-${kind}`,
        cwd: work,
        prompt: "hi",
        context: "",
        actions: [],
        tools: [],
        appTools: true,
        readOnly: false,
        permissionMode: "bypass",
        codexStorageRoot: join(root, "runner-profiles/codex/prof_work"),
        claudePath: join(bin, "claude"),
        codexPath: join(bin, "codex"),
        agyPath: join(bin, "gemini"),
      })}\n`,
    );
    const code = await exited;
    assert.equal(code, 0, `${kind} failed: ${JSON.stringify(events)}`);
    const seen = JSON.parse(readFileSync(join(log, "seen-env.json"), "utf8"));
    if (kind === "claude") {
      assert.equal(seen.CLAUDE_CONFIG_DIR, profDir);
    } else if (kind === "codex") {
      assert.equal(seen.CODEX_HOME, profDir);
    } else if (kind === "gemini") {
      assert.equal(seen.HOME, profDir);
      assert.equal(seen.AGY_CLI_FORCE_FILE_TOKEN_STORAGE, "1");
    }
  }
});

test("externalSessions does not let isolated runnerProfileDir override personal external Codex lookup", async () => {
  const root = makeTmp("t2e-ext-iso-");
  const home = join(root, "home");
  const bin = join(root, "bin");
  const profDir = join(root, "runner-profiles/codex/prof_work");
  mkdirSync(join(home, ".codex"), { recursive: true });
  mkdirSync(bin, { recursive: true });
  mkdirSync(profDir, { recursive: true });

  const codexBin = join(bin, "codex");
  writeFileSync(
    codexBin,
    `#!${process.execPath}
import { createInterface } from "node:readline";
import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(join(root, "codex-home.txt"))}, String(process.env.CODEX_HOME ?? "__UNSET__"));
createInterface({ input: process.stdin }).on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method === "initialize") process.stdout.write(JSON.stringify({ id: msg.id, result: {} }) + "\\n");
  if (msg.method === "thread/list") process.stdout.write(JSON.stringify({ id: msg.id, result: { data: [{ id: "ext-1", preview: "Terminal Thread", cwd: "/tmp", updatedAt: 1700000000 }], nextCursor: null } }) + "\\n");
});
`,
  );
  chmodSync(codexBin, 0o755);

  const prevHome = process.env.HOME;
  const prevCodex = process.env.CODEX_HOME;
  process.env.HOME = home;
  process.env.CODEX_HOME = profDir;
  try {
    const res = await externalSessions({
      provider: "codex",
      action: "list",
      codexPath: codexBin,
      runnerProfileDir: profDir,
      runnerProfileDirs: { codex: profDir },
    });
    assert.equal(res.sessions.length, 1);
    assert.equal(res.sessions[0].title, "Terminal Thread");
    const seenCodexHome = readFileSync(join(root, "codex-home.txt"), "utf8");
    assert.notEqual(seenCodexHome, profDir);
  } finally {
    process.env.HOME = prevHome;
    if (prevCodex === undefined) Reflect.deleteProperty(process.env, "CODEX_HOME");
    else process.env.CODEX_HOME = prevCodex;
  }
});
