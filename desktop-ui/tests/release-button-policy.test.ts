import assert from "node:assert/strict";
import test from "node:test";
import { releaseButtonLabel } from "../src/components/release-button-policy.ts";

test("the update button retains its label until a busy install reports a stage", () => {
  for (const [language, expected] of [
    ["ko", "v0.2.0으로 업데이트"],
    ["en", "Update to v0.2.0"],
  ] as const) {
    const base = { language, version: "0.2.0" };
    assert.equal(releaseButtonLabel({ ...base, busy: false, stage: "installing" }), expected);
    assert.equal(releaseButtonLabel({ ...base, busy: true }), expected);
    assert.equal(releaseButtonLabel({ ...base, busy: true, stage: null }), expected);
  }
});

test("progress is rounded, capped and omitted when the total is unknown", () => {
  for (const [language, download, install] of [
    ["ko", "다운로드 중…", "설치 중…"],
    ["en", "Downloading…", "Installing…"],
  ] as const) {
    const base = {
      language,
      version: "0.2.0",
      busy: true,
      stage: "downloading",
      downloaded: 2,
    } as const;
    assert.equal(releaseButtonLabel({ ...base, total: 3 }), `${download} 67%`);
    assert.equal(releaseButtonLabel({ ...base, total: 1 }), `${download} 100%`);
    for (const total of [undefined, null, 0, -1])
      assert.equal(releaseButtonLabel({ ...base, total }), download);
    assert.equal(releaseButtonLabel({ ...base, stage: "installing" }), install);
  }
});
