import assert from "node:assert/strict";
import {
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
import { after, test } from "node:test";
import { codexStorage } from "../../integrations/agent-bridge/codex-storage.ts";
import { ensureGeminiProxy } from "../../integrations/agent-bridge/gemini-tools.ts";
import { fakeSpace, launchFake } from "./fixtures/scripted-run.mjs";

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
  const profileRoot = join(root, "profile-root");
  const proxyFile = join(root, "proxy.mjs");
  mkdirSync(realHome, { recursive: true });
  writeFileSync(proxyFile, "");

  const previous = { HOME: process.env.HOME, T2E_PROFILE_ROOT: process.env.T2E_PROFILE_ROOT };
  process.env.HOME = realHome;
  try {
    assert.equal(ensureGeminiProxy({ proxyPath: proxyFile, profileDir }), true);
    assert.equal(existsSync(join(profileDir, ".gemini/config/mcp_config.json")), true);
    process.env.T2E_PROFILE_ROOT = profileRoot;
    assert.equal(ensureGeminiProxy({ proxyPath: proxyFile }), true);
    const written = JSON.parse(readFileSync(join(profileRoot, "gemini/mcp_config.json"), "utf8"));
    assert.equal(written.mcpServers.t2e.args[0], proxyFile);
    assert.equal(existsSync(join(realHome, ".gemini/config/mcp_config.json")), false);
  } finally {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) Reflect.deleteProperty(process.env, name);
      else process.env[name] = value;
    }
  }
});

test("agent-bridge injects isolated profile directories into Claude, Codex, and Gemini subprocesses", async (t) => {
  for (const kind of ["claude", "codex", "gemini"]) {
    const space = fakeSpace(t);
    const profDir = join(space.root, "runner-profiles", kind, "prof_work");
    mkdirSync(profDir, { recursive: true });
    const inspectEnv = join(space.root, `inspect-${kind}.mjs`);
    writeFileSync(
      inspectEnv,
      `import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(join(space.log, "seen-env.json"))}, JSON.stringify({
  HOME: process.env.HOME,
  CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR,
  CODEX_HOME: process.env.CODEX_HOME,
  AGY_CLI_FORCE_FILE_TOKEN_STORAGE: process.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE,
}));
`,
    );
    const runner = join(space.bin, kind);
    writeFileSync(
      runner,
      readFileSync(runner, "utf8").replace("\n", `\n"${process.execPath}" "${inspectEnv}"\n`),
    );

    const bridge = launchFake(t, {
      kind,
      space,
      env: { FAKE_MODE: "complete" },
      config: {
        runnerProfileId: "prof_work",
        runnerProfileDir: profDir,
        runnerProfileDirs: { [kind]: profDir },
        sessionId: `prof-${kind}`,
        prompt: "hi",
        actions: [],
        tools: [],
        readOnly: false,
        codexStorageRoot: join(space.root, "runner-profiles/codex/prof_work"),
      },
    });
    const code = await bridge.exited;
    assert.equal(code, 0, `${kind} failed: ${JSON.stringify(bridge.events)}`);
    const seen = JSON.parse(readFileSync(join(space.log, "seen-env.json"), "utf8"));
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
