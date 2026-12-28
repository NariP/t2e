import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const areas = {
  "src-tauri/declarations/recognition": {
    rule_markers: "금지",
    template_markers: "템플릿",
    soft_markers: "선호",
    rule_words: "must",
    rule_phrases: "do not",
    completion_markers: "머지됨|blocked",
    completion_words: "done",
    strong_markers: "발송",
    weak_markers: "마감",
    status_words: "verified",
    status_starts: "남은 일|todo",
    month_units: "월",
    day_units: "일",
    stale_markers: "남음:|pr #",
    prohibitions: "하지 말|never ",
    review_pass: "통과|passed",
    review_fix: "수정 필요|needs_fix",
    verdict_labels: "판정|verdict",
    design_requests: "설계|design",
    output_words: "작업 폴더|save",
    input_words: "참고|read",
    destination_particles: "으로",
    path_particles: "에서",
    connection_requests: "깃허브연결|connectgithub",
    auto_names: "자동모드|automode",
    auto_refusals: "말고|off",
    auto_requests: "켜|enable",
    html_placeholders: "html 지원|html only",
    recruiting_terms: "채용|job offer",
    secret_bundle_ids: "com.apple.passwords",
    development_apps: "t2e.dev",
    secret_apps: "키체인 접근|passwords",
    own_apps: "티투이|t2e",
  },
  "desktop-ui/src/lib/recognition": { title_modifiers: "코드 수정 금지|tier:" },
  "addons/youtube-player/ui/recognition": {
    wake_names: "티투이",
    player_names: "유튜브|youtube",
    pause_commands: "꺼",
    next_commands: "다음 영상",
    mute_commands: "음소거",
    play_commands: "다시 틀어",
    object_particles: "을",
    search_endings: "검색해서",
    request_endings: "해줘",
    autoplay_words: "재생",
  },
  "integrations/agent-bridge/recognition": {
    rate_limits: "호출 한도|429",
    negative_headings: "하지 말 것|do not",
    visual_limits: "렌더 금지",
    visual_requests: "read-only",
    visual_topics: "브라우저|preview",
    readback_limits: "재조회 생략|skip recheck",
    readback_topics: "확인 호출|verify",
    access_errors: "권한|bot fight",
    connection_errors: "연결|profile",
    observation_errors: "페이지가 변경|expired",
    discovery_errors: "찾|scroll",
    estimate_units: "시간|seconds",
    estimate_prefixes: "대략|approx",
    estimate_words: "짐작|guess",
  },
  "integrations/browser-engine/src/recognition": {
    publish_buttons: "게시하기|submit order",
    publish_modifiers: "selected",
    count_units: "건",
    failed_actions: "게시",
    failure_suffixes: "되지 않",
    failure_messages: "payment failed",
    pending_messages: "확인 중|pending",
    pin_labels: "핀번호|pin",
    code_labels: "인증 번호|otp",
    card_labels: "카드 번호|cvv",
    identity_labels: "주민등록 번호|ssn",
    risky_actions: "결제|send",
    verification_buttons: "인증하기|verify code",
  },
  "integrations/webview/recognition": {
    name: "성명|fullname",
    organization: "회사명|companyname",
    "organization-title": "직책|jobtitle",
    "address-level2": "도시|city",
    "country-name": "국가|country",
    email: "이메일주소|email",
    tel: "전화번호|phone",
    "street-address": "도로명주소|address",
    "postal-code": "우편번호|zip",
  },
  "integrations/chrome-extension/recognition": {
    detail_buttons: "자세히|Next",
    publish_buttons: "게시|Publish",
  },
};
function validate(area, examples, data) {
  assert.deepEqual(Object.keys(data).sort(), Object.keys(examples).sort());
  const literal =
    area.startsWith("src-tauri") ||
    area.startsWith("desktop-ui") ||
    area.endsWith("chrome-extension");
  for (const [name, cases] of Object.entries(examples)) {
    const { ko, en } = data[name];
    const terms = [...ko, ...en];
    assert.ok(terms.every((term) => typeof term === "string" && term.length > 0));
    const pattern = literal ? null : new RegExp(`^(?:${terms.join("|")})$`, "u");
    const matches = (input) => (pattern ? pattern.test(input) : terms.includes(input));
    for (const example of cases.split("|")) assert.ok(matches(example), `${name} ${example}`);
    for (const other of ["", "unrelated!", "무관한 문구"]) assert.ok(!matches(other), name);
  }
}

for (const [area, examples] of Object.entries(areas)) {
  test(area, () => {
    const data = JSON.parse(readFileSync(`${area}.json`, "utf8"));
    validate(area, examples, data);
    for (const key of Object.keys(examples)) {
      const incomplete = { ...data };
      delete incomplete[key];
      assert.throws(() => validate(area, examples, incomplete), { code: "ERR_ASSERTION" });
    }
  });
}

test("isolated fields use both languages without the module scope", async (t) => {
  const { JSDOM } = await import("jsdom");
  const { privateFields } = await import(
    "../../integrations/browser-engine/src/private-fields.mjs"
  );
  const dom = new JSDOM(
    `<html lang="en"><body>
    <input aria-label="인증 번호"><input aria-label="verification code">
    <input aria-label="카드번호"><input aria-label="security code">
    <input aria-label="계좌 번호"><input aria-label="account number">
    <input type=password aria-label="핀번호"><input type=password aria-label="PIN">
    <input aria-label="card catalog"><input aria-label="인증서"></body></html>`,
    { runScripts: "outside-only" },
  );
  t.after(() => dom.window.close());
  const w = dom.window;
  w.HTMLElement.prototype.getClientRects = () => [{}];
  const result = w.eval(`(${privateFields})()`);
  assert.deepEqual(
    Array.from(result.fields, (f) => f.kind),
    ["code", "code", "card", "card", "other", "other", "other", "other"],
  );
});
