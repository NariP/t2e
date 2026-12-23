import assert from "node:assert/strict";
import { resolve } from "node:path";
import { type TestContext, test } from "node:test";
import { mountDesktop } from "../../tests/desktop/dom-fixture.mjs";
import { buildUi as build } from "../../tests/support/ui.mjs";
import * as git from "../src/features/organizations/git-policy.ts";
import {
  type Directory,
  addOrganization,
  emptyDirectory,
} from "../src/features/organizations/policy.ts";

const src = resolve(import.meta.dirname, "../src");
const bundle = build({
  stdin: {
    resolveDir: src,
    loader: "tsx",
    contents: `
    import {createRoot} from "react-dom/client";
    import {OrganizationManager} from "./components/organization-manager";
    createRoot(document.getElementById("root")).render(<OrganizationManager/>);
  `,
  },
  alias: { "@": src },
  bundle: true,
  write: false,
  jsx: "automatic",
  loader: { ".css": "empty", ".svg": "dataurl", ".png": "dataurl", ".webp": "dataurl" },
  define: { "process.env.NODE_ENV": '"production"' },
});
const author = { id: "first", org: "personal", name: "First", email: "first@example.test" };
const initial = () => addOrganization(emptyDirectory(), "team", "Team");

test("edits validate the author and scope, unbinding restores the default and deletion clears only its bindings", () => {
  let dir = git.addGitProfile(initial(), author);
  dir = git.addGitProfile(dir, { ...author, id: "second" });
  dir = git.addGitProfile(dir, { ...author, id: "third", org: "team" });
  dir = git.bindGitProfile(dir, "personal", null, "first");
  dir = git.bindGitProfile(dir, "personal", "/repo", "second");
  dir = git.bindGitProfile(dir, "team", "/repo", "third");
  const edited = git.updateGitProfile(dir, { ...author, name: " Revised " });
  assert.equal(git.routeGitProfile(edited, "personal", null)?.name, "Revised");
  assert.equal(git.routeGitProfile(dir, "personal", null)?.name, "First");
  assert.throws(() => git.updateGitProfile(dir, { ...author, email: "invalid" }));
  assert.throws(() => git.updateGitProfile(dir, { ...author, org: "team" }));
  assert.throws(() => git.updateGitProfile(dir, { ...author, account: "unavailable" }));
  const cleared = git.unbindGitProfile(edited, "personal", "/repo");
  assert.equal(git.routeGitProfile(cleared, "personal", "/repo")?.id, "first");
  const removed = git.removeGitProfile(edited, "personal", "second");
  assert.equal(removed.git?.bindings.length, 2);
  assert.equal(git.routeGitProfile(removed, "team", "/repo")?.id, "third");
  assert.equal(git.removeGitProfile(removed, "personal", "first").git?.bindings.length, 1);
});

async function setup(t: TestContext, logins: string[] = []) {
  let dir: Directory = initial();
  dir.current = "personal";
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const view = mountDesktop(
    (await bundle).outputFiles[0].text,
    {
      async invoke(name: string, args: Record<string, unknown>) {
        calls.push({ name, args });
        if (name === "read_profile_section") return args.section === "organizations" ? dir : null;
        if (name === "write_profile_section" && args.section === "organizations") {
          dir = structuredClone(args.value as Directory);
          return;
        }
        if (name === "workspace_query" && (args.request as { kind: string }).kind === "projects")
          return [
            { id: "p", org: "personal", name: "Sample", path: "/repo" },
            { id: "t", org: "team", name: "Other", path: "/other" },
          ];
        if (name === "gh_accounts") return logins;
        if (name === "gh_login_start") return { id: "login", state: "starting" };
        if (name === "gh_login_cancel" || name === "gh_login_open") return;
        throw Error(name);
      },
    },
    { events: true },
  );
  t.after(() => view.close());
  await view.find(() => view.doc.querySelector(".git-profile-settings"), "Git settings");
  const select = async (name: string) => {
    const option = await view.find(
      () =>
        [...view.doc.querySelectorAll('[role="option"]')].find((el) =>
          el.textContent.includes(name),
        ),
      name,
    );
    option.dispatchEvent(
      new view.doc.defaultView.KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
  };
  return { ...view, dir: () => dir, calls, select };
}

const success = {
  id: "login",
  state: "succeeded",
  accountId: "account-1",
  host: "github.com",
  service: "https://github.com",
  handle: "@octo",
  name: "Octo",
  email: "octo@example.test",
};

test("gh login saves a scoped OAuth account and first default without a token in the renderer", async (t) => {
  const view = await setup(t);
  await view.click("Personal 연결");
  await view.click("GitHub로 로그인 (gh)");
  assert.deepEqual(
    { ...view.calls.find((c) => c.name === "gh_login_start")?.args },
    { organizationId: "personal", host: "github.com" },
  );
  view.emit("t2e:gh-login", { ...success, id: "unrelated" });
  assert.equal(view.dir().accounts.length, 0);
  view.emit("t2e:gh-login", {
    id: "login",
    state: "waiting_browser",
    code: "ABCD-1234",
    url: "https://github.com/login/device",
  });
  let copied = "";
  Object.defineProperty(view.doc.defaultView.navigator, "clipboard", {
    value: {
      writeText: async (value: string) => {
        copied = value;
      },
    },
  });
  await view.click("코드 복사");
  assert.equal(copied, "ABCD-1234");
  assert.match(view.doc.body.textContent, /ABCD-1234/);
  await view.click("인증 페이지 열기");
  assert.equal(view.calls.find((c) => c.name === "gh_login_open")?.args.id, "login");
  view.emit("t2e:gh-login", success);
  await view.find(() => view.dir().git?.bindings.length, "default binding");
  const dir = view.dir();
  assert.deepEqual(dir.accounts[0]?.scope, ["personal"]);
  assert.equal(dir.accounts[0]?.kind, "oauth");
  assert.equal(dir.accounts[0]?.secretRef, success.accountId);
  assert.equal(dir.accounts[0]?.service, success.service);
  assert.equal(git.routeGitProfile(dir, "personal", null)?.account, success.accountId);
  assert.equal(git.routeGitProfile(dir, "personal", null)?.email, success.email);
  assert.ok(!view.calls.some((c) => c.name === "store_key"));
  assert.doesNotMatch(view.doc.body.textContent, /ABCD-1234/);
});

test("cancelling the matching gh session ignores a late success", async (t) => {
  const view = await setup(t);
  await view.click("Personal 연결");
  await view.click("GitHub로 로그인 (gh)");
  await view.click("로그인 취소");
  assert.equal(view.calls.find((c) => c.name === "gh_login_cancel")?.args.id, "login");
  view.emit("t2e:gh-login", { id: "login", state: "cancelled" });
  await view.button("GitHub로 로그인 (gh)");
  view.emit("t2e:gh-login", success);
  await view.click("작성자 추가");
  await view.field("작성자 이름", "First");
  await view.field("이메일", "first@example.test");
  await view.click("저장");
  await view.find(
    () => view.dir().git?.profiles.some((profile) => profile.name === "First"),
    "an author saved after the late success",
  );
  assert.equal(view.dir().accounts.length, 0);
  assert.deepEqual(
    view.dir().git?.profiles.map((profile) => profile.name),
    ["First"],
  );
});

test("manual author edit, GitHub login preserving default, project override, reset and delete", async (t) => {
  const view = await setup(t);
  await view.click("Personal 연결");
  await view.click("작성자 추가");
  await view.field("작성자 이름", "First");
  await view.field("이메일", "first@example.test");
  await view.click("저장");
  await view.click("First 편집");
  await view.field("작성자 이름", "Revised");
  await view.click("변경 저장");
  await view.button("Revised 편집");
  await view.click("GitHub로 로그인 (gh)");
  view.emit("t2e:gh-login", success);
  await view.button("Octo 편집");
  const chosen = () => git.routeGitProfile(view.dir(), "personal", "/repo")?.name;
  assert.equal(chosen(), "Revised");
  assert.doesNotMatch(view.doc.body.textContent, /Other/);
  await view.click("Sample Git 프로필");
  await view.select("Octo");
  await view.find(() => chosen() === "Octo", "project override");
  await view.click("Sample Git 프로필");
  await view.select("조직 기본값");
  await view.find(() => chosen() === "Revised", "reset override");
  await view.click("Octo 기본 지정");
  await view.find(() => chosen() === "Octo", "change default");
  await view.click("Octo 삭제");
  await view.click("삭제 확인");
  await view.find(() => view.dir().git?.profiles.length === 1, "delete");
  assert.equal(view.dir().git?.bindings.length, 0);
  assert.equal(view.dir().accounts.length, 1);
});

test("reconnecting the same handle preserves the edited author and isolates another organization", () => {
  const first = git.connectGitHub(initial(), "personal", success);
  const linked = first.git?.profiles[0];
  assert.ok(linked);
  const edited = git.updateGitProfile(first, { ...linked, name: "Custom" });
  const again = git.connectGitHub(edited, "personal", { ...success, accountId: "renewed" });
  assert.equal(again.accounts.length, 1);
  assert.equal(again.accounts[0]?.secretRef, "renewed");
  assert.equal(git.routeGitProfile(again, "personal", null)?.name, "Custom");
  const team = git.connectGitHub(again, "team", { ...success, accountId: "team-id" });
  assert.equal(git.routeGitProfile(team, "team", null)?.account, "team-id");
  assert.equal(team.accounts.length, 2);
  assert.throws(() => git.updateGitProfile(team, { ...linked, account: "team-id" }));
});

test("author editing switches records without retaining another profile's fields", async (t) => {
  const view = await setup(t);
  await view.click("Personal 연결");
  await view.click("GitHub로 로그인 (gh)");
  view.emit("t2e:gh-login", success);
  await view.button("Octo 편집");
  await view.click("작성자 추가");
  await view.field("작성자 이름", "Another");
  await view.field("이메일", "another@example.test");
  await view.click("저장");
  await view.click("Another 편집");
  await view.click("Octo 편집");
  assert.equal(
    view.doc.querySelector('.git-profile-settings input[type="email"]').value,
    success.email,
  );
});

test("an HTTPS account is selectable only for the permitted organization", async (t) => {
  const view = await setup(t);
  await view.click("Personal 연결");
  await view.click("GitHub로 로그인 (gh)");
  view.emit("t2e:gh-login", success);
  await view.button("Octo 편집");
  await view.click("작성자 추가");
  await view.field("작성자 이름", "Other author");
  await view.field("이메일", "author@example.test");
  await view.click("HTTPS 계정");
  await view.select("GitHub @octo");
  await view.click("저장");
  await view.button("Other author 편집");
  assert.equal(view.dir().git?.profiles[1]?.account, success.accountId);
  await view.click("Team 연결");
  await view.click("작성자 추가");
  await view.click("HTTPS 계정");
  await view.find(() => view.doc.querySelector('[role="option"]'), "account options");
  const optionsText = [...view.doc.querySelectorAll('[role="option"]')]
    .map((el) => el.textContent)
    .join(" ");
  assert.doesNotMatch(optionsText, /@octo|Other author/);
});

test("choosing an existing CLI login saves only its name without starting device auth", async (t) => {
  const view = await setup(t, ["active", "chosen"]);
  await view.click("Personal 연결");
  await view.button("@active 연결");
  await view.click("@chosen 연결");
  await view.find(
    () => git.routeGitProfile(view.dir(), "personal", null)?.cliLogin === "chosen",
    "CLI connection",
  );
  assert.deepEqual(view.dir().accounts, []);
  assert.ok(!view.calls.some((c) => ["store_key", "gh_login_start"].includes(c.name)));
  await view.click("chosen 편집");
  await view.field("작성자 이름", "Edited");
  await view.click("변경 저장");
  await view.button("Edited 편집");
  assert.equal(git.routeGitProfile(view.dir(), "personal", null)?.cliLogin, "chosen");
  assert.throws(() => git.connectCli(initial(), "team", "--invalid"));
  assert.throws(() => git.connectCli(initial(), "team", "two\nlines"));
});
