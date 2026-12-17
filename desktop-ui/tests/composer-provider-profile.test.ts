import assert from "node:assert/strict";
import { resolve } from "node:path";
import { type TestContext, test } from "node:test";
import { mountDesktop } from "../../tests/desktop/dom-fixture.mjs";
import { buildUi as build } from "../../tests/support/ui.mjs";

const src = resolve(import.meta.dirname, "../src");
const bundle = build({
  stdin: {
    resolveDir: src,
    loader: "tsx",
    contents: `
        import { createRoot } from "react-dom/client";
        import { useState } from "react";
        import { signals } from "./lib/signals";
        import { ModelSettings } from "./components/model-settings";
        import { ProviderProfileSelect } from "./components/provider-profile-select";
        function Harness({ pinned, record }) {
          const [provider, change] = useState("claude");
          const [pin, setPin] = useState(null);
          signals.settingsTab.useOn(tab => record("tab", tab));
          return <>
            <ProviderProfileSelect provider={provider}
              onChangeProvider={next => { change(next); record("provider", next); }}
              pinnedProfileId={pin}
              onSelectPinnedProfile={pinned ? id => { setPin(id); record("pin", id); } : undefined} />
            <ModelSettings compact provider={provider} model="opus" effort=""
              pinnedProfileId={pin} onChange={() => {}} />
          </>;
        }
        const root = createRoot(document.getElementById("root"));
        window.start = props => root.render(<Harness {...props} />);
      `,
  },
  alias: { "@": src },
  bundle: true,
  write: false,
  jsx: "automatic",
  loader: { ".css": "empty" },
  define: { "process.env.NODE_ENV": '"production"', "import.meta.env.MODE": '"test"' },
}).then((result) => result.outputFiles[0].text);

async function setup(
  t: TestContext,
  { pinned = false, hide = false, missing = false, empty = false, reject = false } = {},
) {
  const calls: [string, unknown][] = [];
  const record = (key: string, arg: unknown) => calls.push([key, arg]);
  const values = (key: string) => calls.filter(([name]) => name === key).map(([, arg]) => arg);
  const claude = [
    {
      id: "a",
      label: "비밀팀",
      accountHint: "alex@example.test",
      connected: true,
      orgId: "private",
      isActive: true,
    },
    {
      id: "b",
      label: "숨김팀",
      accountHint: "private@example.test",
      connected: true,
      orgId: "private",
      isActive: false,
    },
  ];
  const codex = [
    { id: "c", label: "기본", accountHint: "", connected: false, isActive: true },
    { id: "d", label: "업무", accountHint: "work@example.test", connected: true, isActive: false },
  ];
  const gemini = [
    { id: "e", label: "Gemini Team", accountHint: "", connected: true, isActive: true },
  ];
  const providers = { claude, codex: empty ? [] : codex, gemini };
  const code = await bundle;
  const view = mountDesktop(
    code,
    {
      async invoke(
        command: string,
        args: { provider: string; runner: keyof typeof providers; profileId: string },
      ) {
        if (command === "runner_profiles_status") {
          record("status", command);
          if (missing) throw new Error("runner_profiles_status unavailable");
          return {
            providers: Object.fromEntries(
              Object.entries(providers).map(([runner, rows]) => [
                runner,
                {
                  activeProfileId: rows.find((p) => p.isActive)?.id,
                  profiles: rows.map((p) => ({ ...p, runner })),
                },
              ]),
            ),
          };
        }
        if (command === "runner_profile_activate") {
          record("activate", structuredClone(args));
          if (reject) throw new Error("busy");
          const profiles = providers[args.runner];
          for (const profile of profiles) profile.isActive = profile.id === args.profileId;
          return profiles.find((p) => p.isActive);
        }
        if (command === "model_catalog") {
          record("catalog", args.provider);
          return [{ id: "opus", name: "Opus", efforts: [] }];
        }
        if (command === "custom_providers_list") return [];
        throw new Error(command);
      },
    },
    { events: true, storage: { "t2e.hide": JSON.stringify({ on: hide, orgs: ["private"] }) } },
  );
  t.after(() => view.close());
  const { doc, find } = view;
  doc.defaultView.start({ pinned, record });
  await find(() => values("catalog").length, "initial catalog");
  const trigger = () => doc.querySelector('button[aria-haspopup="dialog"][aria-label^="실행기"]');
  async function open() {
    const button = await find(() => trigger(), "runner trigger");
    button.click();
    return find(() => doc.querySelector('[role="dialog"]'), "profile dialog");
  }
  const closed = () => find(() => !doc.querySelector('[role="dialog"]'), "dialog closed");
  return { doc, find, values, trigger, open, closed };
}

test("model settings keep model and effort controls separate from runner profiles", async (t) => {
  const { doc, find, values, trigger } = await setup(t);
  await find(() => trigger()?.querySelector('[data-slot="avatar"]'), "active profile");
  assert.equal(values("status").length, 1);
  const button = doc.querySelector(".composer-model-trigger");
  button.click();
  const dialog = await find(
    () => doc.querySelector('[aria-label="모델 및 에포트 설정"]'),
    "model settings",
  );
  assert.ok(dialog.querySelector('[aria-label="모델 선택"]'));
  assert.ok(dialog.querySelector('[aria-label="에포트 선택"]'));
  assert.doesNotMatch(dialog.textContent, /프로필 추가 · 로그인 관리|고정 프로필 적용 중/);
  assert.ok(!dialog.querySelector(".composer-profile-section, .composer-profile-row"));
  assert.doesNotMatch(button.getAttribute("aria-label"), /프로필/);
});

test("runner sections show connected avatars, account hints and login status and switch globally", async (t) => {
  const { open, trigger, values, closed, find } = await setup(t);
  const dialog = await open();
  const sections = [...dialog.querySelectorAll("section")];
  assert.deepEqual(
    sections.map((s) => s.getAttribute("aria-label")),
    ["Claude Code", "Codex", "Gemini"],
  );
  assert.equal(dialog.querySelectorAll('[data-slot="avatar"]').length, 5);
  assert.equal(dialog.querySelectorAll('[data-slot="avatar-badge"]').length, 4);
  assert.equal(trigger().querySelector('[data-slot="avatar-fallback"]').textContent, "AL");
  assert.ok(trigger().querySelector('[data-slot="avatar-badge"]'));
  assert.ok(trigger().querySelector(".agent-mark.claude"));
  assert.match(sections[0].textContent, /비밀팀.*alex@example.test/);
  assert.equal(sections[2].querySelector('[data-slot="avatar-fallback"]').textContent, "GT");
  const [offline, work] = sections[1].querySelectorAll("button");
  assert.match(offline.textContent, /로그인 필요/);
  assert.ok(!offline.querySelector('[data-slot="avatar-badge"]'));
  assert.ok(work.querySelector(".agent-mark.codex"));
  assert.match(work.textContent, /업무.*work@example.test/);
  work.click();
  await closed();
  assert.deepEqual(values("provider"), ["codex"]);
  assert.deepEqual(values("activate"), [{ runner: "codex", profileId: "d" }]);
  await find(
    () => trigger().querySelector('[data-slot="avatar-fallback"]')?.textContent === "WO",
    "new active avatar",
  );
});

test("pinning switches runner and catalog locally and the active row clears the pin", async (t) => {
  const { open, closed, trigger, values, find } = await setup(t, { pinned: true });
  const first = await open();
  first.querySelectorAll('section[aria-label="Codex"] button')[1].click();
  await closed();
  await find(() => values("catalog").includes("codex"), "pinned catalog");
  assert.deepEqual(values("provider"), ["codex"]);
  assert.deepEqual(values("pin"), ["d"]);
  assert.equal(trigger().querySelector('[data-slot="avatar-fallback"]').textContent, "WO");
  const second = await open();
  assert.match(second.querySelector('section[aria-label="Codex"]').textContent, /고정/);
  const before = values("catalog").length;
  second.querySelector('section[aria-label="Codex"] button').click();
  await closed();
  await find(() => values("catalog").length > before, "global profile catalog");
  assert.deepEqual(values("pin"), ["d", null]);
  assert.deepEqual(values("activate"), []);
});

test("hide mode masks the active avatar and hint and removes inactive private profiles", async (t) => {
  const { open, trigger } = await setup(t, { hide: true });
  const dialog = await open();
  const section = dialog.querySelector('section[aria-label="Claude Code"]');
  assert.equal(section.querySelectorAll("button").length, 1);
  assert.match(section.textContent, /프로필/);
  assert.doesNotMatch(section.outerHTML + trigger().outerHTML, /비밀|숨김|alex|private|AL|PR/);
});

test("management opens the agents tab and closes the picker", async (t) => {
  const { open, closed, values } = await setup(t);
  const dialog = await open();
  const manage = [...dialog.querySelectorAll("button")].find((b) =>
    b.textContent.includes("프로필 추가 · 로그인 관리…"),
  );
  assert.ok(manage);
  manage.click();
  await closed();
  assert.deepEqual(values("tab"), ["agents"]);
});

test("missing profile status still allows runner selection without activation", async (t) => {
  const { open, closed, values } = await setup(t, { missing: true });
  const dialog = await open();
  dialog.querySelector('section[aria-label="Gemini"] button').click();
  await closed();
  assert.deepEqual(values("provider"), ["gemini"]);
  assert.deepEqual(values("activate"), []);
});

test("empty and single-profile runners can be selected without changing the global account", async (t) => {
  const { open, closed, trigger, values } = await setup(t, { empty: true });
  const first = await open();
  first.querySelector('section[aria-label="Codex"] button').click();
  await closed();
  assert.ok(!trigger().querySelector('[data-slot="avatar"]'));
  const second = await open();
  second.querySelector('section[aria-label="Gemini"] button').click();
  await closed();
  assert.equal(trigger().querySelector('[data-slot="avatar-fallback"]').textContent, "GT");
  assert.deepEqual(values("provider"), ["codex", "gemini"]);
  assert.deepEqual(values("activate"), []);
});

test("failed activation keeps the previous runner and allows retry", async (t) => {
  const { open, trigger, find, values } = await setup(t, { reject: true });
  const dialog = await open();
  const work = dialog.querySelectorAll('section[aria-label="Codex"] button')[1];
  work.click();
  await find(() => values("activate").length && !work.disabled, "switch attempt finished");
  assert.deepEqual(values("provider"), []);
  assert.equal(trigger().getAttribute("aria-expanded"), "true");
  assert.equal(trigger().getAttribute("aria-label"), "실행기: Claude Code");
});
