import assert from "node:assert/strict";
import test from "node:test";
import {
  CODE_MESSAGES,
  err,
  errorMessage,
  errorText,
  ignoreOptional,
  isExternalSessionUnlinked,
  isMissingCommand,
  maskSecrets,
  ok,
  optionalRead,
} from "./error-text.ts";

const failed = { ko: "설정을 저장하지 못했어요.", en: "Couldn't save the settings." };

test("a raw English host error becomes what failed plus a next step in the display language", () => {
  const ko = errorText("Error: connection refused (os error 61)", failed, "ko");
  assert.equal(ko.text, "설정을 저장하지 못했어요. 인터넷 연결을 확인한 뒤 다시 시도해 주세요.");
  assert.equal(ko.detail, "connection refused (os error 61)");
  const en = errorText(new TypeError("Failed to fetch"), failed, "en");
  assert.equal(
    en.text,
    "Couldn't save the settings. Check your internet connection and try again.",
  );
  assert.equal(en.detail, "Failed to fetch");
});

test("prefixes and stack lines never reach the body and the detail drops them", () => {
  const error = new Error("TypeError: Cannot read properties of undefined (reading 'id')");
  error.stack = "TypeError: x\n    at App (app.js:1:2)";
  const shown = errorText(error, failed, "ko");
  assert.equal(shown.text, "설정을 저장하지 못했어요. 잠시 후 다시 시도해 주세요.");
  assert.equal(shown.detail, "Cannot read properties of undefined (reading 'id')");
  const multi = errorText("Error: boom\n    at run (x.js:1)\n    at main (y.js:2)", failed, "ko");
  assert.equal(multi.detail, "boom");
  assert.doesNotMatch(`${shown.text}${shown.detail}`, /TypeError|Error:|\bat App\b/);
});

test("a host rejection already written for the user in the display language is shown as is", () => {
  for (const error of [
    "이 프로젝트에 연결된 대화를 선택해 주세요.",
    new Error("Error: GitHub 계정을 다시 연결해 주세요."),
    { message: "원격 연결 오류" },
    { error: "Slack 알림을 가져오지 못했어요. 수집 설정에서 계정을 다시 연결해 주세요." },
  ]) {
    const shown = errorText(error, failed, "ko");
    assert.equal(shown.detail, undefined, JSON.stringify(shown));
    assert.doesNotMatch(shown.text, /^Error/);
    assert.doesNotMatch(shown.text, /설정을 저장하지 못했어요/);
  }
  assert.equal(
    errorMessage("Sign in again to continue.", failed, "en"),
    "Sign in again to continue.",
  );
  assert.equal(
    errorMessage("이 프로젝트에 연결된 대화를 선택해 주세요.", failed, "en"),
    "Couldn't save the settings. Try again in a moment.",
  );
});

test("Korean text that carries command names, internal IDs or paths falls back to plain words", () => {
  for (const raw of [
    "sync_external_session 실패",
    "대화 2f1c9a0e-1111-4222-8333-444455556666 를 찾지 못했어요",
    "파일을 열 수 없어요: /Users/someone/project/a.txt",
    "Slack 채널 C0123456789 권한이 없어요",
  ]) {
    const shown = errorText(raw, failed, "ko");
    assert.match(shown.text, /^설정을 저장하지 못했어요\./, raw);
    assert.ok(shown.detail, raw);
  }
});

test("tokens, keys, personal paths and emails are masked inside the detail", () => {
  const raw = [
    "request failed for someone@example.com",
    "in /Users/someone/work/repo and /home/other/x and C:\\Users\\third\\y",
    "Authorization: Bearer abc.def.ghi token=ghp_abcdefghijklmnop1234 api_key=sk-live-12345678",
    "slack xoxb-1234-abcdef github_pat_ABCDEFGHIJKLMNOP1234 AKIAABCDEFGHIJKLMNOP",
    "jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl secret 0123456789abcdef0123456789abcdefXYZ",
  ].join("\n");
  const { detail } = errorText(raw, failed, "ko");
  for (const leaked of [
    "someone@example.com",
    "/Users/someone",
    "/home/other",
    "C:\\Users\\third",
    "abc.def.ghi",
    "ghp_abcdefghijklmnop1234",
    "sk-live-12345678",
    "xoxb-1234-abcdef",
    "github_pat_ABCDEFGHIJKLMNOP1234",
    "AKIAABCDEFGHIJKLMNOP",
    "eyJhbGciOiJIUzI1NiJ9",
    "0123456789abcdef0123456789abcdefXYZ",
  ])
    assert.ok(!detail.includes(leaked), `${leaked} leaked: ${detail}`);
  assert.match(detail, /~\/work\/repo/);
  assert.equal(maskSecrets("password: hunter2"), "password: •••");
});

test("common host error shapes pick the next step and unknown shapes ask to retry", () => {
  const cases = [
    ["HTTP status 401 Unauthorized", "계정 연결을 확인하고 다시 로그인해 주세요."],
    ["EACCES: permission denied, open 'x'", "파일 접근 권한을 확인해 주세요."],
    ["ENOENT: no such file or directory", "대상이 옮겨졌거나 지워졌는지 확인해 주세요."],
    ["429 Too Many Requests", "잠시 후 다시 시도해 주세요."],
    ["ENOSPC: no space left on device", "저장 공간을 비운 뒤 다시 시도해 주세요."],
    [
      "Storage changed. Review the selection again.",
      "그사이 파일이 바뀌었어요. 정리할 항목을 다시 확인해 주세요.",
    ],
    [
      "This cleanup review is no longer available. Review it again.",
      "이미 정리했거나 확인한 지 15분이 지났어요. 정리할 항목을 다시 확인해 주세요.",
    ],
    [{ code: 7 }, "잠시 후 다시 시도해 주세요."],
    [undefined, "잠시 후 다시 시도해 주세요."],
  ];
  for (const [raw, hint] of cases)
    assert.equal(
      errorMessage(raw, "목록을 불러오지 못했어요.", "ko"),
      `목록을 불러오지 못했어요. ${hint}`,
    );
  assert.equal(errorText(undefined, failed, "ko").detail, undefined);
  assert.equal(errorMessage("boom", undefined, "en"), "That didn't finish. Try again in a moment.");
});

test("an already prepared text passes through unchanged", () => {
  const prepared = errorText("boom", failed, "ko");
  assert.equal(errorText(prepared, "다른 문구", "ko"), prepared);
});

test("optional helpers settle without throwing", async () => {
  assert.equal(await optionalRead(Promise.reject(new Error("x")), null), null);
  assert.equal(await optionalRead(Promise.resolve(3), null), 3);
  assert.equal(ignoreOptional(Promise.reject(new Error("x"))), undefined);
});

test("a single-language copy keeps its next step in the same language", () => {
  assert.equal(
    errorMessage("boom", "목록을 불러오지 못했어요.", "en"),
    "목록을 불러오지 못했어요. 잠시 후 다시 시도해 주세요.",
  );
  assert.equal(
    errorMessage("boom", "Couldn't load.", "ko"),
    "Couldn't load. Try again in a moment.",
  );
});

test("AppResult helpers, all 12 common error codes, and masked English details work consistently", () => {
  assert.deepEqual(ok(42), { ok: true, data: 42 });
  const codes = Object.keys(CODE_MESSAGES);
  assert.equal(codes.length, 12);
  for (const code of codes) {
    const shown = errorText(
      {
        code,
        message: "Raw failure for user@example.com in /Users/alice/secret",
        detail: "Bearer secret-jwt-token at /Users/alice/app",
      },
      failed,
      "ko",
    );
    assert.equal(shown.text, `설정을 저장하지 못했어요. ${CODE_MESSAGES[code].ko}`);
    assert.ok(shown.detail);
    assert.ok(!shown.detail.includes("secret-jwt-token"));
    assert.ok(!shown.detail.includes("/Users/alice"));
  }
  const wrapped = err(new Error("ECONNREFUSED 127.0.0.1"), failed);
  assert.equal(wrapped.ok, false);
  assert.equal(wrapped.error.code, "offline");
  assert.match(wrapped.error.message ?? "", /인터넷 연결/);
  assert.equal(errorText(wrapped, failed, "ko").text, wrapped.error.message);
  assert.equal(
    isMissingCommand("Command onboarding_login_start not found", "onboarding_login_start"),
    true,
  );
  assert.equal(
    isMissingCommand(
      "Unexpected fixture host command: onboarding_login_start",
      "onboarding_login_start",
    ),
    true,
  );
  assert.equal(isMissingCommand("Install the codex CLI", "onboarding_login_start"), false);
});

test("missing tab group permission points to the Chrome extension popup", () => {
  const message =
    "Enable conversation tab groups in the T2E Chrome extension popup, then try again.";
  const openFailed = { ko: "탭을 열지 못했어요.", en: "Could not open the tab." };
  assert.equal(
    errorMessage(message, openFailed, "ko"),
    "탭을 열지 못했어요. Chrome 확장 팝업에서 '대화 탭 그룹 허용'을 먼저 켜 주세요.",
  );
  assert.equal(errorMessage(message, openFailed, "en"), message);
});

test("external sync recognizes the link code and the old in-flight failure in either language", () => {
  const legacy = "외부 대화와 이어지는 지점을 찾지 못했어요. 기존 기록은 유지했어요.";
  const english = "The source file no longer contains the linked conversation.";
  assert.equal(isExternalSessionUnlinked(undefined), false);
  assert.equal(isExternalSessionUnlinked("Choose a linked conversation."), false);
  for (const error of [
    "t2e:external:unlinked",
    new Error("t2e:external:unlinked"),
    legacy,
    english,
  ]) {
    assert.ok(isExternalSessionUnlinked(error));
    assert.equal(errorMessage(error, failed, "ko"), legacy);
    assert.equal(errorMessage(error, failed, "en"), english);
  }
});
