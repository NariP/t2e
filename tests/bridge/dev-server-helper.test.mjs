import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const helper = fileURLToPath(
  new URL("../../integrations/agent-bridge/dev-servers.ts", import.meta.url),
);
const scratch = mkdtempSync(join(tmpdir(), "t2e-dev-server-helper-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

const listRequest = (root) =>
  Buffer.from(JSON.stringify({ action: "list", root, sessionId: "session-a" })).toString("base64");

test("the dev server helper answers when it is started through a linked folder", () => {
  const linked = join(scratch, "linked-bridge");
  symlinkSync(dirname(helper), linked, "dir");
  const out = spawnSync(
    process.execPath,
    [join(linked, "dev-servers.ts"), listRequest(join(scratch, "servers"))],
    { encoding: "utf8" },
  );
  assert.equal(out.status, 0, out.stderr);
  assert.deepEqual(JSON.parse(out.stdout), []);
});

test("the helper answers in the display language named in its request, English when none is named", () => {
  const ask = (request) =>
    spawnSync(process.execPath, [helper, Buffer.from(JSON.stringify(request)).toString("base64")], {
      encoding: "utf8",
    });
  const root = join(scratch, "servers-language");
  const refused = (language) =>
    ask({
      action: "start",
      root,
      sessionId: "s",
      command: "pnpm test",
      cwd: scratch,
      language,
    }).stderr.trim();
  assert.equal(
    refused(undefined),
    "Only a single dev server start command is supported. Use a regular terminal for builds and tests.",
  );
  assert.equal(
    refused("en"),
    "Only a single dev server start command is supported. Use a regular terminal for builds and tests.",
  );
  assert.equal(
    refused("ko"),
    "단일 개발 서버 실행 명령만 지원합니다. 빌드·테스트는 일반 터미널을 사용하세요.",
  );
  const wrong = (language) =>
    ask({ action: "bogus", root, sessionId: "s", language }).stderr.trim();
  assert.equal(wrong(undefined), "The server request is not valid.");
  assert.equal(wrong("ko"), "서버 요청이 올바르지 않습니다.");
  const stranger = (language) =>
    ask({ action: "stop", root, sessionId: "s", id: "x", language }).stderr.trim();
  assert.equal(stranger(undefined), "This server doesn't belong to this chat.");
  assert.equal(stranger("ko"), "이 대화의 서버가 아닙니다.");
});

test("server labels follow the display language", async (t) => {
  const { showIn } = await import("../../integrations/agent-bridge/language.ts");
  const { serverCommand } = await import("../../integrations/agent-bridge/dev-servers.ts");
  t.after(() => showIn(undefined));
  const labels = () => [
    serverCommand("vite", scratch).label,
    serverCommand("next dev", scratch).label,
    serverCommand("python3 -m http.server 8000", scratch).label,
  ];
  showIn("en");
  assert.deepEqual(labels(), ["Dev server", "Next.js", "HTTP preview"]);
  showIn("ko");
  assert.deepEqual(labels(), ["개발 서버", "Next.js", "HTTP 미리보기"]);
});

test("a server started from a run tells the helper the run's display language", async () => {
  const { managedServerHook } = await import("../../integrations/agent-bridge/dev-servers.ts");
  const hook = managedServerHook(
    { cwd: scratch, sessionId: "s", devServerRoot: join(scratch, "hooked"), language: "ko" },
    helper,
  );
  const out = await hook({ tool_name: "Bash", tool_input: { command: "vite" }, cwd: scratch });
  const encoded = out.hookSpecificOutput.updatedInput.command.split(" ").at(-1).replaceAll("'", "");
  assert.equal(JSON.parse(Buffer.from(encoded, "base64").toString()).language, "ko");
});

test("a run passes its translations to the server helper", async () => {
  const { managedServerHook } = await import("../../integrations/agent-bridge/dev-servers.ts");
  const languagePack = { "Dev server": "開発サーバー" };
  const hook = managedServerHook(
    {
      cwd: scratch,
      sessionId: "s",
      devServerRoot: join(scratch, "hooked"),
      language: "en",
      languagePack,
    },
    helper,
  );
  const out = await hook({ tool_name: "Bash", tool_input: { command: "vite" }, cwd: scratch });
  const encoded = out.hookSpecificOutput.updatedInput.command.split(" ").at(-1).replaceAll("'", "");
  assert.deepEqual(
    JSON.parse(Buffer.from(encoded, "base64").toString()).languagePack,
    languagePack,
  );
});

test("server hook only carries helper translations", async () => {
  const { managedServerHook } = await import("../../integrations/agent-bridge/dev-servers.ts");
  const languagePack = { "Dev server": "Serveur", unrelated: "extra" };
  const result = await managedServerHook(
    { devServerRoot: scratch, sessionId: "a", cwd: scratch, languagePack },
    helper,
  )({ tool_name: "Bash", tool_input: { command: "vite" } });
  const command = result.hookSpecificOutput.updatedInput.command;
  const request = JSON.parse(Buffer.from(command.split("'").at(-2), "base64").toString());
  assert.deepEqual(request.languagePack, { "Dev server": "Serveur" });
});
