import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { conversationApp, dom, ledger, until } from "./conversation-helpers.mjs";
import { ACCOUNT, TOKEN, git, gitDirectory, header, repository } from "./dev-tools-helpers.mjs";

const API = "3c5d7e9f-1a2b-4c3d-8e4f-5a6b7c8d9e0f";

test("the pull request stack shows each PR as a card, restacks the branch onto the merged parent's base, pushes with lease and updates the PR base through the GitHub connector", async (t) => {
  const directory = {
    ...gitDirectory,
    accounts: [
      ...gitDirectory.accounts,
      {
        id: API,
        owner: "personal",
        scope: ["personal"],
        label: "GitHub API",
        service: "github",
        kind: "api-key",
        archived: false,
      },
    ],
  };
  const app = await conversationApp(t, { organizations: directory });
  await app.backend.invoke("store_key", { id: ACCOUNT, value: TOKEN });
  await app.backend.invoke("store_key", { id: API, value: "synthetic-api-token" });
  await writeFile(join(app.root, "fixture-git-header.txt"), header(TOKEN));
  const { path, bare } = await repository(app);
  git(path, "switch", "-qc", "parent");
  await writeFile(join(path, "parent.txt"), "parent\n");
  git(path, "add", "parent.txt");
  git(path, "commit", "-qm", "parent");
  const parent = git(path, "rev-parse", "HEAD");
  git(path, "switch", "-qc", "child");
  await writeFile(join(path, "child.txt"), "child\n");
  git(path, "add", "child.txt");
  git(path, "commit", "-qm", "child");
  const oldHead = git(path, "rev-parse", "HEAD");
  git(path, "switch", "-q", "main");
  git(path, "merge", "--squash", "-q", "parent");
  git(path, "commit", "-qm", "merged parent");
  const main = git(path, "rev-parse", "HEAD");
  git(path, "push", "-q", bare, "main", "child");
  git(path, "switch", "-q", "child");
  const ref = (name, sha) => ({ ref: name, sha, repo: { full_name: "demo/example" } });
  await writeFile(
    join(app.root, "fixture-pulls.json"),
    JSON.stringify([
      {
        number: 1,
        title: "Foundation",
        state: "closed",
        merged_at: "2026-12-01",
        head: ref("parent", parent),
        base: ref("main", main),
      },
      {
        number: 2,
        title: "Next feature",
        state: "open",
        merged_at: null,
        head: ref("child", oldHead),
        base: ref("parent", parent),
      },
    ]),
  );
  const view = await app.restart();
  const ui = dom(view);
  await ui.openProjects();
  await ui.click("sample-app");
  await ui.send("Start");
  await ui.shows("Local runner response");
  await ui.click("Git 작업");
  await ui.click("PR 스택");
  await ui.click("GitHub PR 커넥터 등록");
  await ui.click("Connector credentials");
  await ui.choose("Allow service credentials for this origin", "github");
  await ui.choose("Account for this connector", `GitHub API · ${API.slice(0, 8)}`);
  await ui.click("Save credential binding");
  await ui.button("Connector credentials");
  await ui.click("PR 불러오기");
  await ui.shows("#1 Foundation");
  await ui.shows("#2 Next feature");
  await ui.shows("child → parent · open");
  await ui.shows("parent → main · merged");
  const actions = () =>
    JSON.parse(
      JSON.stringify(
        app.backend.calls.filter((c) => c.command === "project_git_action").map((c) => c.args),
      ),
    );
  const before = actions().length;
  await ui.click("스택 재정렬 검토");
  await ui.click("스택 재정렬 적용");
  await ui.shows("스택 재정렬 완료");
  assert.deepEqual(actions()[before].action, {
    kind: "preview",
    operation: "restack",
    target: "main",
    message: "",
    upstream: parent,
  });
  const head = git(path, "rev-parse", "HEAD");
  assert.notEqual(head, oldHead);
  assert.equal(git(path, "rev-parse", "HEAD^"), main);
  assert.equal(git(bare, "rev-parse", "refs/heads/child"), oldHead, "nothing is published yet");
  await ui.click("원격 변경 검토");
  await ui.click("푸시 적용");
  await ui.shows("푸시 완료");
  assert.equal(git(bare, "rev-parse", "refs/heads/child"), head);
  const push = actions()
    .filter((a) => a.action.operation === "push")
    .at(-1);
  assert.equal(push.action.upstream, oldHead);
  await ui.click("PR 기준 변경 검토");
  await ui.click("PR 기준 변경");
  await ui.shows("PR 기준을 변경했어요.");
  const stored = JSON.parse(await readFile(join(app.root, "fixture-pulls.json"), "utf8"));
  assert.equal(stored[1].base.ref, "main");
  const calls = await ledger(app, "fixture-connector-calls.jsonl");
  assert.deepEqual(
    calls.map((c) => [c.method, new URL(c.url).pathname]),
    [
      ["GET", "/repos/demo/example/pulls"],
      ["GET", "/repos/demo/example/pulls/2"],
      ["PATCH", "/repos/demo/example/pulls/2"],
    ],
  );
  assert.ok(calls.every((c) => c.account === API));
});
