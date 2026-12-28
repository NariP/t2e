import assert from "node:assert/strict";
import { test } from "node:test";
import pipelines from "../../src-tauri/declarations/release-pipelines.json" with { type: "json" };
import {
  isBuildConsole,
  regionLabel,
} from "../src/components/cloud-build-approvals-text-policy.ts";
import { releaseConfirmation, releaseState } from "../src/components/cloud-releases-text-policy.ts";

test("every release action keeps its confirmation words in both languages", () => {
  const deployment = "dpl_1";
  const decision = { action: "oracle_approve", deployment, stage: "s", reason: "ok" } as const;
  for (const [request, en, ko] of [
    [
      { action: "vercel_redeploy", deployment, production: true, latest: false },
      ["Confirm redeployment", "Confirm and deploy"],
      ["재배포 확인", "확인하고 배포"],
    ],
    [
      { action: "vercel_promote", deployment },
      ["Confirm application to the service", "Confirm and apply"],
      ["서비스에 적용 확인", "확인하고 적용"],
    ],
    [
      { action: "oracle_run", pipeline: "p" },
      ["Confirm pipeline run", "Confirm and deploy"],
      ["파이프라인 실행 확인", "확인하고 배포"],
    ],
    [
      { ...decision, approve: true },
      ["Confirm deployment approval", "Confirm and approve"],
      ["배포 승인 확인", "확인하고 승인"],
    ],
    [
      { ...decision, approve: false },
      ["Confirm deployment denial", "Confirm and deny"],
      ["배포 거절 확인", "확인하고 거절"],
    ],
  ] as const) {
    assert.deepEqual(Object.values(releaseConfirmation(request, "en")), en);
    assert.deepEqual(Object.values(releaseConfirmation(request, "ko")), ko);
  }
});

test("release states keep their labels and tones, and an unknown state shows as it came", () => {
  for (const [state, en, ko, tone] of [
    ["READY", "Ready", "준비됨", "success"],
    ["ERROR", "Failed", "실패", "error"],
    ["CANCELED", "Canceled", "취소됨", "neutral"],
    ["BUILDING", "Building", "빌드 중", "info"],
    ["QUEUED", "Waiting", "대기 중", "info"],
    ["INITIALIZING", "Preparing", "준비 중", "info"],
    ["ACTIVE", "Active", "활성", "success"],
    ["IN_PROGRESS", "In progress", "진행 중", "info"],
    ["SUCCEEDED", "Success", "성공", "success"],
    ["FAILED", "Failed", "실패", "error"],
    ["ACCEPTED", "Accepted", "접수됨", "info"],
    ["PAUSED", "PAUSED", "PAUSED", "neutral"],
  ] as const) {
    assert.deepEqual(releaseState(state, "en"), { label: en, tone });
    assert.deepEqual(releaseState(state, "ko"), { label: ko, tone });
  }
  assert.deepEqual(releaseState(null, "en"), { label: null, tone: "neutral" });
});

test("build regions keep their names, and an unknown region keeps the name the service gave", () => {
  for (const [region, en, ko] of [
    ["global", "Global", "공용"],
    ["asia-northeast3", "Seoul", "서울"],
    ["asia-northeast1", "Tokyo", "도쿄"],
    ["asia-northeast2", "Osaka", "오사카"],
    ["asia-east1", "Taiwan", "대만"],
    ["asia-east2", "Hong Kong", "홍콩"],
    ["asia-southeast1", "Singapore", "싱가포르"],
    ["us-central1", "Iowa", "아이오와"],
    ["us-west1", "Oregon", "오리건"],
    ["europe-west1", "Belgium", "벨기에"],
  ] as const) {
    assert.equal(regionLabel({ value: region, label: "x" }, "en"), `${en} · ${region}`);
    assert.equal(regionLabel({ value: region, label: "x" }, "ko"), `${ko} · ${region}`);
  }
  assert.equal(regionLabel({ value: "mars-1", label: "Mars · mars-1" }, "ko"), "Mars · mars-1");
});

test("only the declared console opens from a build", () => {
  const home = pipelines.buildApprovals.consoleBaseUrl;
  assert.equal(home, "https://console.cloud.google.com/cloud-build/builds");
  assert.ok(isBuildConsole(new URL(`${home}/global/1?project=p`)));
  for (const address of [
    "http://console.cloud.google.com/x",
    "https://console.cloud.google.com.evil.test/x",
    "https://user@console.cloud.google.com/x",
    "https://user:pw@console.cloud.google.com/x",
  ])
    assert.ok(!isBuildConsole(new URL(address)), address);
});

test("the declaration names each service the way the screens show it", () => {
  const { buildApprovals, releases } = pipelines;
  assert.deepEqual(
    [buildApprovals.providerLabel, buildApprovals.systemLabel, buildApprovals.cloudLabel],
    ["GCP", "Cloud Build", "Google Cloud"],
  );
  assert.deepEqual(
    [releases.vercel.providerLabel, releases.oci.providerLabel],
    ["Vercel", "Oracle"],
  );
  assert.equal(releases.oci.accountLabel, "Oracle DevOps");
});
