import assert from "node:assert/strict";
import { resolve } from "node:path";
import { type TestContext, test } from "node:test";
import { mountDesktop } from "../../tests/desktop/dom-fixture.mjs";
import { buildUi as build } from "../../tests/support/ui.mjs";
import type { RemoteDevice, RemoteStatus } from "../src/components/remote-settings-policy.ts";
import { type Text, textFor } from "../src/lib/translation.ts";

const src = resolve(import.meta.dirname, "../src");
const bundle = build({
  stdin: {
    resolveDir: src,
    loader: "tsx",
    contents: `
      import { validateCustomProvider } from "./components/custom-provider-policy";
      import * as remote from "./components/remote-settings-policy";
      import { profileFailed } from "./components/runner-profiles-text";
      import { emptyAccountMessage, vaultText } from "./components/vault-text";
      window.lib = { validateCustomProvider, ...remote, profileFailed, emptyAccountMessage, vaultText };
    `,
  },
  alias: { "@": src },
  bundle: true,
  write: false,
  jsx: "automatic",
  loader: { ".css": "empty" },
  define: { "process.env.NODE_ENV": '"production"' },
});

type Lib = typeof import("../src/components/remote-settings-policy.ts") &
  typeof import("../src/components/vault-text.ts") &
  typeof import("../src/components/runner-profiles-text.ts") &
  Pick<typeof import("../src/components/custom-provider-policy.ts"), "validateCustomProvider">;
async function lib(t: TestContext): Promise<Lib> {
  const view = mountDesktop((await bundle).outputFiles[0].text, { invoke: async () => null });
  t.after(() => view.close());
  return (view.doc.defaultView as unknown as { lib: Lib }).lib;
}

const en = textFor("en");
const ko = textFor("ko");
const status = (over: Partial<RemoteStatus> = {}): RemoteStatus => ({
  pendingCodeId: null,
  enabled: true,
  restoreOnLaunch: false,
  listening: true,
  url: null,
  localUrl: "",
  error: null,
  devices: [],
  ...over,
});
const device = (over: Partial<RemoteDevice> = {}): RemoteDevice => ({
  id: "d",
  name: "Phone",
  projects: ["p", "gone"],
  execute: true,
  expires: 0,
  expired: false,
  ...over,
});

test("remote access help reads in the display language", async (t) => {
  const {
    pairingHelp,
    restoreHelp,
    remoteToggleLabel,
    remoteExecuteHelp,
    devicePermission,
    deviceScope,
  } = await lib(t);
  const cases = [
    [
      (text: Text) => pairingHelp(text, null, false, false),
      "Codes can be made in the installed Mac app.",
      "코드는 설치된 Mac 앱에서 만들 수 있어요.",
    ],
    [
      (text: Text) => pairingHelp(text, null, false, true),
      "Checking remote access…",
      "원격 연결 상태 확인 중…",
    ],
    [
      (text: Text) => pairingHelp(text, status({ enabled: false }), false, true),
      "Turn on remote access first.",
      "먼저 원격 연결을 켜 주세요.",
    ],
    [
      (text: Text) => pairingHelp(text, status(), true, true),
      "A code works once, within 5 minutes.",
      "코드는 5분 동안 한 번만 사용할 수 있어요.",
    ],
    [
      (text: Text) => restoreHelp(text, status()),
      "When the app opens again, remote access starts turned off.",
      "앱을 다시 열면 원격 연결이 꺼진 채로 시작해요.",
    ],
    [
      (text: Text) => restoreHelp(text, null),
      "Turning on remote access also turns on automatic start.",
      "원격 연결을 켜면 자동 시작도 함께 켜져요.",
    ],
    [(text: Text) => remoteToggleLabel(text, true), "Turn off remote access", "원격 연결 끄기"],
    [
      (text: Text) => remoteExecuteHelp(text, true),
      "Connected devices can request, approve and edit tasks.",
      "연결한 기기에서 작업을 요청하고, 승인하거나 수정할 수 있어요.",
    ],
    [(text: Text) => devicePermission(text, device()), "Can run", "실행 허용"],
    [(text: Text) => devicePermission(text, device({ expired: true })), "Expired", "만료됨"],
    [
      (text: Text) => deviceScope(text, device(), [{ id: "p", name: "Sample" } as never]),
      "Sample, Removed project · Chosen projects",
      "Sample, 제거된 프로젝트 · 개별 프로젝트",
    ],
  ] as const;
  for (const [text, english, korean] of cases) {
    assert.equal(text(en), english);
    assert.equal(text(ko), korean);
  }
});

test("vault wording reads in the display language for each mode", async (t) => {
  const { vaultText, emptyAccountMessage } = await lib(t);
  assert.equal(vaultText(en, "accounts").addThis, "Add this account");
  assert.equal(vaultText(ko, "accounts").addThis, "이 계정 등록");
  assert.equal(vaultText(en, "secrets").heading(2), "Stored items 2");
  assert.equal(vaultText(ko, "secrets").heading(2), "보관 항목 2");
  assert.equal(vaultText(en, "secrets").manage, "Manage stored items");
  assert.equal(vaultText(ko, "secrets").manage, "보관함 관리");
  assert.equal(emptyAccountMessage(en, "x", false, "accounts"), "No results.");
  assert.equal(emptyAccountMessage(ko, "", true, "accounts"), "보관한 항목이 없어요.");
  assert.equal(emptyAccountMessage(en, "", false, "secrets"), "No saved keys or passwords.");
  assert.equal(emptyAccountMessage(ko, "", false, "secrets"), "저장한 키나 비밀번호가 없어요.");
});

test("custom provider problems read in the display language", async (t) => {
  const { validateCustomProvider } = await lib(t);
  const draft = {
    name: "Local",
    protocol: "openai-compatible" as const,
    baseUrl: "ftp://invalid.local",
    modelId: "model",
    apiKeyVaultAlias: "",
    capabilities: [],
  };
  assert.equal(
    validateCustomProvider(draft, en),
    "The base URL must start with http:// or https://.",
  );
  assert.equal(
    validateCustomProvider(draft, ko),
    "Base URL은 http:// 또는 https:// 주소여야 해요.",
  );
  assert.equal(validateCustomProvider({ ...draft, name: " " }, en), "Enter a provider name.");
  assert.equal(validateCustomProvider({ ...draft, name: " " }, ko), "제공자 이름을 입력해 주세요.");
});

test("runner profile failures carry both languages", async (t) => {
  const { profileFailed } = await lib(t);
  for (const failure of Object.values(profileFailed)) {
    assert.match(failure.en, /^Could not /u);
    assert.match(failure.ko, /못했어요\.$/u);
  }
});
