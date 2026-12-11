import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { act, conversationApp, dom, until } from "./conversation-helpers.mjs";
import { ACCOUNT, TOKEN, git, gitDirectory, header, repository } from "./dev-tools-helpers.mjs";

test("Git action cards review then apply rebase, amend, reset, push, pull, continue and abort on the real repository, sign rewritten commits with the organization profile and push only with its credential", async (t) => {
  const app = await conversationApp(t, { organizations: gitDirectory });
  await app.backend.invoke("store_key", { id: ACCOUNT, value: TOKEN });
  await writeFile(join(app.root, "fixture-git-header.txt"), header(TOKEN));
  const { path, bare } = await repository(app);
  git(path, "switch", "-qc", "feature");
  await writeFile(join(path, "feature.txt"), "feature\n");
  git(path, "add", "feature.txt");
  git(path, "commit", "-qm", "feature");
  git(path, "switch", "-q", "main");
  await writeFile(join(path, "main.txt"), "main\n");
  git(path, "add", "main.txt");
  git(path, "commit", "-qm", "main moves");
  git(path, "switch", "-q", "feature");
  const view = await app.restart();
  const ui = dom(view);
  await ui.openProjects();
  await ui.click("sample-app");
  await ui.send("Start");
  await ui.shows("Local runner response");
  await ui.click("Git 작업");
  await ui.shows("feature");
  const gitCalls = app.backend.calls.filter((c) => c.command === "session_git");
  assert.ok(gitCalls.some((c) => c.args.pr === true && Array.isArray(c.args.ids)));
  const actions = () =>
    JSON.parse(
      JSON.stringify(
        app.backend.calls.filter((c) => c.command === "project_git_action").map((c) => c.args),
      ),
    );
  const review = async (name, done) => {
    const before = actions().length;
    await ui.click(`${name} 검토`);
    await ui.button(`${name} 적용`);
    const [preview] = actions().slice(before);
    if (!done) return preview;
    await ui.click(`${name} 적용`);
    await ui.shows(done);
    const [, apply] = actions().slice(before);
    assert.deepEqual(apply.action.kind, "apply");
    return preview;
  };
  const head = () => git(path, "rev-parse", "HEAD");
  const thread = actions()[0].thread;
  const snapshot = await app.backend.invoke("session_git", { ids: [thread], pr: true });
  assert.equal(snapshot[thread]?.branch, "feature");
  assert.equal(snapshot[thread]?.mergeInto, "main");
  assert.equal(snapshot[thread]?.pr, null);
  await ui.choose("기준 브랜치", "main");
  const rebase = await review("리베이스", "리베이스 완료");
  assert.deepEqual(rebase, {
    thread,
    action: { kind: "preview", operation: "rebase", target: "main", message: "", upstream: "" },
  });
  git(path, "merge-base", "--is-ancestor", "main", "feature");
  assert.equal(
    git(path, "log", "-1", "--format=%cn <%ce>"),
    "Personal Author <author@example.invalid>",
  );

  const beforeAmend = head();
  await view.field("커밋 메시지", "feature reviewed");
  const amend = await review("커밋 수정", "커밋 수정 완료");
  assert.deepEqual(amend.action, {
    kind: "preview",
    operation: "amend",
    target: "main",
    message: "feature reviewed",
    upstream: "",
  });
  assert.equal(git(path, "log", "-1", "--format=%s"), "feature reviewed");
  assert.equal(git(path, "rev-parse", "HEAD^"), git(path, "rev-parse", "main"));

  const reset = await review("복구 지점으로 재설정", "복구 지점으로 재설정 완료");
  assert.equal(reset.action.operation, "reset");
  assert.equal(head(), beforeAmend);

  const pending = actions().length;
  await ui.click("푸시 검토");
  await ui.click("Git 작업 취소");
  await ui.click("푸시 검토");
  await ui.button("푸시 적용");
  assert.deepEqual(
    actions()
      .slice(pending)
      .map((a) => a.action.kind),
    ["preview", "preview"],
    "a cancelled card applies nothing",
  );
  await ui.click("푸시 적용");
  await ui.shows("푸시 완료");
  assert.equal(git(bare, "rev-parse", "refs/heads/feature"), head());

  await writeFile(join(path, "local.txt"), "local\n");
  git(path, "add", "local.txt");
  git(path, "commit", "-qm", "local");
  await writeFile(join(app.root, "fixture-git-header.txt"), header("another-token"));
  await review("푸시");
  await ui.click("푸시 적용");
  await until(() => ui.all('[role="alert"]').some((el) => el.textContent.trim()), "push refused");
  assert.notEqual(git(bare, "rev-parse", "refs/heads/feature"), head());
  await writeFile(join(app.root, "fixture-git-header.txt"), header(TOKEN));

  const other = join(app.root, "other-clone");
  git(app.root, "clone", "-q", "-b", "feature", bare, other);
  await writeFile(join(other, "remote.txt"), "remote\n");
  git(other, "add", "remote.txt");
  git(other, "commit", "-qm", "remote change");
  git(other, "push", "-q", "origin", "feature");
  const pull = await review("풀", "풀 완료");
  assert.equal(pull.action.operation, "pull");
  git(path, "merge-base", "--is-ancestor", git(bare, "rev-parse", "refs/heads/feature"), "HEAD");

  git(path, "switch", "-q", "main");
  await writeFile(join(path, "feature.txt"), "main side\n");
  git(path, "add", "feature.txt");
  git(path, "commit", "-qm", "main conflicts");
  git(path, "switch", "-q", "feature");
  await ui.click("Git 작업");
  await ui.click("Git 작업");
  await ui.choose("기준 브랜치", "main");
  await review("리베이스");
  await ui.click("리베이스 적용");
  await ui.shows("충돌이 발생했어요");
  const abort = await review("리베이스 취소", "리베이스 취소 완료");
  assert.equal(abort.action.operation, "abort");
  assert.equal(git(path, "status", "--porcelain"), "");

  await ui.choose("기준 브랜치", "main");
  await review("리베이스");
  await ui.click("리베이스 적용");
  await ui.shows("충돌이 발생했어요");
  await writeFile(join(path, "feature.txt"), "resolved\n");
  git(path, "add", "feature.txt");
  const resume = await review("리베이스 계속", "리베이스 계속 완료");
  assert.equal(resume.action.operation, "continue");
  git(path, "merge-base", "--is-ancestor", "main", "HEAD");
  assert.equal(git(path, "show", "HEAD:feature.txt"), "resolved");
});

test("a Git card in a reply asks before push and reset, sends only the confirmed operation and opens the changed files in the code view", async (t) => {
  const app = await conversationApp(t, { organizations: gitDirectory });
  await app.backend.invoke("store_key", { id: ACCOUNT, value: TOKEN });
  await writeFile(join(app.root, "fixture-git-header.txt"), header(TOKEN));
  const { path, bare, project } = await repository(app);
  git(path, "switch", "-qc", "feature");
  await writeFile(join(path, "feature.txt"), "feature\n");
  git(path, "add", "feature.txt");
  git(path, "commit", "-qm", "feature");
  const { id: thread } = await act(app, {
    kind: "newThread",
    space: project,
    title: "Rebased work",
  });
  git(path, "update-ref", `refs/t2e/recovery/${thread}`, "main");
  const card = {
    op: "rebase",
    result: "done",
    was: { ahead: 1, behind: 0, head: git(path, "rev-parse", "HEAD") },
    state: {
      branch: "feature",
      base: "main",
      ahead: 1,
      behind: 0,
      head: git(path, "rev-parse", "HEAD"),
    },
  };
  await act(app, {
    kind: "localExchange",
    id: thread,
    text: "Rebase my branch",
    answer: `Done.\n\n\`\`\`t2e-git\n${JSON.stringify(card)}\n\`\`\``,
  });
  const view = await app.restart();
  const ui = dom(view);
  const asked = [];
  let answer = false;
  ui.w.confirm = (message) => {
    asked.push(message);
    return answer;
  };
  await ui.openProjects();
  await ui.click("sample-app");
  await ui.openSession("Rebased work");
  await ui.shows("rebase onto main");
  const actions = () =>
    JSON.parse(
      JSON.stringify(
        app.backend.calls.filter((c) => c.command === "project_git_action").map((c) => c.args),
      ),
    );
  await ui.click("reset");
  await until(
    () => ui.all('[role="alert"]').some((el) => el.textContent.includes("Git 작업을 취소했어요")),
    "cancelled",
  );
  assert.equal(asked.length, 1);
  assert.deepEqual(
    actions().map((a) => [a.thread, a.action.kind, a.action.operation]),
    [[thread, "preview", "reset"]],
  );
  await writeFile(join(path, "feature.txt"), "edited\n");
  await ui.click("코드에서 보기");
  await until(
    () =>
      view.doc.querySelector('#workbench-panel [role="tab"][aria-selected="true"]')?.textContent ===
      "변경 파일",
    "changes tab",
  );
  await until(
    () => view.doc.querySelector("#workbench-panel")?.textContent.includes("feature.txt"),
    "changed file listed",
  );
  const viewed = app.backend.calls.filter((c) => c.command === "code_view");
  assert.ok(viewed.some((c) => c.args.sessionId === thread && c.args.what === "changes"));
  answer = true;
  await ui.click("push --force-with-lease");
  await ui.shows("push 했어요");
  assert.equal(asked.length, 2);
  assert.match(asked[1], /"operation": "push"/);
  assert.match(asked[1], /"branch": "feature"/);
  assert.deepEqual(
    actions()
      .slice(1)
      .map((a) => [a.thread, a.action.kind, a.action.operation ?? ""]),
    [
      [thread, "preview", "push"],
      [thread, "apply", ""],
    ],
  );
  assert.equal(git(bare, "rev-parse", "refs/heads/feature"), git(path, "rev-parse", "HEAD"));
});
