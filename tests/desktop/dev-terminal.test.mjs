import assert from "node:assert/strict";
import test from "node:test";
import { conversationApp, dom, until } from "./conversation-helpers.mjs";
import { ACCOUNT, TOKEN, git, gitDirectory, repository } from "./dev-tools-helpers.mjs";

async function openTerminal(ui) {
  await ui.openProjects();
  await ui.click("sample-app");
  await ui.send("Start");
  await ui.shows("Local runner response");
  ui.type(await ui.composer(), "/terminal");
  const option = await until(
    () =>
      ui
        .all('[role="option"]')
        .find((el) => el.querySelector("strong")?.textContent === "/terminal"),
    "/terminal option",
  );
  option.click();
  await ui.click("터미널 열기");
  return until(() => ui.all(".xterm-helper-textarea")[0], "terminal input");
}

test("the project terminal runs a shell in the project folder where commits carry the organization Git profile and only that repository host gets the profile credential", async (t) => {
  const app = await conversationApp(t, { organizations: gitDirectory });
  await app.backend.invoke("store_key", { id: ACCOUNT, value: TOKEN });
  const { path, project } = await repository(app);
  const view = await app.restart();
  const ui = dom(view);
  const input = await openTerminal(ui);
  const screen = () => view.doc.querySelector(".xterm-rows")?.textContent ?? "";
  const run = async (line, marker) => {
    input.dispatchEvent(
      new ui.w.InputEvent("input", { data: line, inputType: "insertText", bubbles: true }),
    );
    input.dispatchEvent(
      new ui.w.KeyboardEvent("keydown", { key: "Enter", keyCode: 13, bubbles: true }),
    );
    await until(() => screen().includes(marker), marker);
  };
  const started = app.backend.calls.filter((c) => c.command === "terminal_start");
  assert.deepEqual(JSON.parse(JSON.stringify(started.map((c) => c.args))), [
    {
      projectId: project,
      provider: "shell",
      sessionId: null,
      permission: "ask",
      remoteControl: false,
    },
  ]);
  await run('export GIT_PAGER=cat; printf "W=%s\\n" "$(pwd -P)"', `W=${path}`);
  await run(
    'git commit -q --allow-empty -m term && git log -1 --format="A=%an<%ae>"',
    "A=Personal Author<author@example.invalid>",
  );
  await run(
    'printf "protocol=https\\nhost=github.com\\npath=demo/example.git\\n\\n" | git credential fill | grep -c "^password=synthetic-git-token$" | sed "s/^/C=/"',
    "C=1",
  );
  await run('env | grep -c synthetic-git-token | sed "s/^/E=/"', "E=0");
  assert.equal(
    git(path, "log", "-1", "--format=%an <%ae>"),
    "Personal Author <author@example.invalid>",
  );
  await ui.click("터미널 종료");
  await until(
    () => app.backend.calls.some((c) => c.command === "terminal_close"),
    "terminal closed",
  );
  const rows = await app.backend.invoke("terminal_list", { projectId: project });
  assert.deepEqual(rows, []);
});

test("F08-06 choosing a vault key in the terminal panel injects it into the new shell and redacts its value from output", async (t) => {
  const keyId = "1a2b3c4d-1111-4222-8333-444455556666";
  const secretValue = "synthetic-demo-key-value-99";
  const app = await conversationApp(t, {
    organizations: {
      ...gitDirectory,
      accounts: [
        ...gitDirectory.accounts,
        {
          id: keyId,
          owner: "personal",
          scope: ["personal"],
          label: "Demo API",
          service: "demo-api",
          kind: "api-key",
          secretRef: keyId,
          archived: false,
        },
      ],
    },
  });
  await app.backend.invoke("store_key", { id: keyId, value: secretValue });
  const { project } = await repository(app);
  const view = await app.restart();
  const ui = dom(view);

  await ui.openProjects();
  await ui.click("sample-app");
  await ui.send("Start");
  await ui.shows("Local runner response");
  ui.type(await ui.composer(), "/terminal");
  const option = await until(
    () =>
      ui
        .all('[role="option"]')
        .find((el) => el.querySelector("strong")?.textContent === "/terminal"),
    "/terminal option",
  );
  option.click();

  const toggle = await until(
    () => view.doc.querySelector(".terminal-keys summary"),
    "terminal keys toggle",
  );
  toggle.click();
  const nameInput = await until(
    () => view.doc.querySelector('input[aria-label="환경 변수 이름"]'),
    "env var name input",
  );
  ui.type(nameInput, "DEMO_API_KEY");
  await ui.choose("주입할 키", "Demo API · demo-api");
  await ui.click("키 추가");
  await ui.click("터미널 열기");

  const input = await until(() => ui.all(".xterm-helper-textarea")[0], "terminal input");
  const started = app.backend.calls.filter((c) => c.command === "terminal_start");
  assert.deepEqual(JSON.parse(JSON.stringify(started.map((c) => c.args))), [
    {
      projectId: project,
      provider: "shell",
      sessionId: null,
      permission: "ask",
      remoteControl: false,
      envSecrets: [{ name: "DEMO_API_KEY", accountId: keyId }],
    },
  ]);

  const screen = () => view.doc.querySelector(".xterm-rows")?.textContent ?? "";
  const run = async (line, marker) => {
    input.dispatchEvent(
      new ui.w.InputEvent("input", { data: line, inputType: "insertText", bubbles: true }),
    );
    input.dispatchEvent(
      new ui.w.KeyboardEvent("keydown", { key: "Enter", keyCode: 13, bubbles: true }),
    );
    await until(() => screen().includes(marker), marker);
  };
  await run('printf "L=%s\\n" "${#DEMO_API_KEY}"', `L=${secretValue.length}`);
  await run('printf "V=%s\\n" "$DEMO_API_KEY"', "V=[REDACTED]");
  assert.equal(screen().includes(secretValue), false, "secret value never leaks in output");
  await ui.click("터미널 종료");
});
