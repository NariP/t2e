import assert from "node:assert/strict";
import { resolve } from "node:path";
import { type TestContext, test } from "node:test";
import { build } from "esbuild";
import { mountDesktop } from "../../tests/desktop/dom-fixture.mjs";

const src = resolve(import.meta.dirname, "../src");
const bundle = build({
  stdin: {
    resolveDir: src,
    loader: "tsx",
    contents: `
      import {createRoot} from "react-dom/client";
      import RemoteApp from "./components/remote-app";
      import {QRCodeSVG} from "qrcode.react";
      import {renderToStaticMarkup} from "react-dom/server";
      import {RemoteSettings} from "./components/remote-settings";
      import {hostCommand} from "./lib/host-commands";
      import {setOrganizations} from "./lib/orgs";
      setOrganizations([{id:"personal",name:"Personal"},{id:"work",name:"Work"}]);
      window.hostCommand = hostCommand;
      window.qr = value => renderToStaticMarkup(<QRCodeSVG value={value} marginSize={4} />);
      window.phone = () => createRoot(document.getElementById("root")).render(<RemoteApp />);
      window.mount = () => createRoot(document.getElementById("root")).render(<RemoteSettings />);
    `,
  },
  alias: { "@": src },
  bundle: true,
  write: false,
  jsx: "automatic",
  loader: {
    ".css": "empty",
    ".md": "text",
    ".woff2": "empty",
    ".svg": "dataurl",
    ".png": "dataurl",
    ".webp": "dataurl",
  },
  define: {
    "process.env.NODE_ENV": '"production"',
    "import.meta.env.DEV": "false",
    "import.meta.env.MODE": '"test"',
  },
});

async function setup(t: TestContext) {
  const issued: unknown[] = [];
  const view = mountDesktop((await bundle).outputFiles[0].text, {
    async invoke(command: string, args: { action: { kind: string } }) {
      if (command === "workspace_query") return { projects: [], sessions: [], bots: [] };
      assert.equal(command, "remote_control");
      if (args.action.kind === "status")
        return {
          url: "https://phone.test",
          devices: [
            { id: "1", organizations: ["personal", "work"], organization: "personal" },
            { id: "2", organization: "work" },
          ],
        };
      issued.push(structuredClone(args));
      return { id: "code", code: "12345678", expires: Date.now() / 1000 + 300 };
    },
  });
  t.after(() => view.close());
  return { ...view, issued, host: view.doc.defaultView.hostCommand };
}

test("remote settings retain both checks, remove just one and issue the selected scope", async (t) => {
  const view = await setup(t);
  view.doc.defaultView.mount();
  await view.button("원격 연결 끄기");
  const create = view.doc.querySelector(".remote-pair-actions button");
  const checks = [...view.doc.querySelectorAll('.remote-organizations [role="checkbox"]')];
  const toggle = async (index: number) => {
    const check = checks[index];
    const before = check.getAttribute("aria-checked");
    check.click();
    await view.find(() => check.getAttribute("aria-checked") !== before, "checkbox toggle");
  };
  assert.equal(create.disabled, true);
  await toggle(0);
  await toggle(1);
  assert.deepEqual(
    checks.map((c) => c.getAttribute("aria-checked")),
    ["true", "true"],
  );
  await toggle(0);
  assert.deepEqual(
    checks.map((c) => c.getAttribute("aria-checked")),
    ["false", "true"],
  );
  await toggle(1);
  assert.equal(create.disabled, true);
  await toggle(0);
  await toggle(1);
  await view.click("연결 코드 만들기");
  assert.deepEqual(view.issued, [
    { action: { kind: "issue", organizations: ["personal", "work"], writable: false } },
  ]);
});

test("remote_code rejects empty selections and sends distinct IDs and explicit write permission", async (t) => {
  const { host, issued } = await setup(t);
  for (const organizations of [undefined, "work", [], [" ", null]]) {
    await assert.rejects(host("remote_code", { organizations }), /하나 이상/);
  }
  await host("remote_code", { organizations: [" personal ", "work", "work", ""], execute: true });
  assert.deepEqual(issued, [
    { action: { kind: "issue", organizations: ["personal", "work"], writable: true } },
  ]);
});

test("remote_status prefers an array and accepts legacy single organization devices", async (t) => {
  const { host } = await setup(t);
  const status = await host("remote_status");
  assert.deepEqual(
    structuredClone(status.devices.map((d: { organizations: string[] }) => d.organizations)),
    [["personal", "work"], ["work"]],
  );
});

test("remote settings render the pairing URL as a QR and copy the raw digits", async (t) => {
  const view = await setup(t);
  const w = view.doc.defaultView;
  let copied = "";
  Object.defineProperty(w.navigator, "clipboard", {
    value: {
      writeText: async (code: string) => {
        copied = code;
      },
    },
  });
  w.mount();
  await view.button("원격 연결 끄기");
  view.doc.querySelector('.remote-organizations [role="checkbox"]').click();
  await view.click("연결 코드 만들기");
  const code = await view.find(() => view.doc.querySelector(".pair-code strong"), "pairing code");
  assert.equal(code.textContent, "1234 5678");
  const expected = view.doc.createElement("div");
  expected.innerHTML = w.qr("https://phone.test/remote#code=12345678");
  const modules = (root: ParentNode) =>
    root.querySelector("svg path:last-child")?.getAttribute("d");
  assert.ok(modules(expected));
  assert.equal(modules(view.doc.querySelector(".pair-code")), modules(expected));
  await view.click("코드 복사");
  assert.equal(copied, "12345678");
});

test("RemoteApp fills leading zeros and scrubs pairing credentials without losing deep links", async (t) => {
  for (const [suffix, expected] of [
    ["#code=01234567", "01234567"],
    ["&code=12345678", "12345678"],
    ["#code=123abc45", ""],
  ]) {
    const view = mountDesktop(
      (await bundle).outputFiles[0].text,
      {},
      { path: `/remote?project=test${suffix}` },
    );
    t.after(() => view.close());
    const w = view.doc.defaultView;
    w.fetch = async () => ({ ok: false, status: 401, json: async () => ({ error: "Pair" }) });
    w.phone();
    const input = await view.find(
      () => view.doc.querySelector('input[inputmode="numeric"]'),
      "phone login",
    );
    assert.equal(input.value, expected);
    assert.equal(w.location.search, "?project=test");
    assert.equal(w.location.hash, "");
    assert.ok(view.doc.querySelector('img[src="/brand/t2e-face-128.webp"][alt="티투이"]'));
  }
});
