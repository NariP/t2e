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
