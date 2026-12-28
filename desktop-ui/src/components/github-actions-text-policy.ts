import type { Text } from "@/features/organizations/language";
import declaration from "../../../src-tauri/declarations/workflow-providers.json" with {
  type: "json",
};

export const {
  title: workflows,
  providerName: provider,
  consoleHost,
} = declaration.workflowProvider;

export const labels = (t: Text): Record<string, string> => ({
  queued: t("Waiting", "대기"),
  in_progress: t("Running", "실행 중"),
  waiting: t("Waiting for approval or conditions", "승인·조건 대기"),
  pending: t("Waiting", "대기"),
  requested: t("Requested", "요청됨"),
  completed: t("Done", "완료"),
  success: t("Success", "성공"),
  failure: t("Failed", "실패"),
  cancelled: t("Cancel", "취소"),
  timed_out: t("Timed out", "시간 초과"),
  skipped: t("Skipped", "건너뜀"),
  neutral: t("Neutral", "중립"),
  action_required: t("Needs attention", "확인 필요"),
});
export const confirmations = (
  t: Text,
): Record<"dispatch" | "approved" | "rejected", { title: string; confirm: string }> => ({
  dispatch: {
    title: t("Run this workflow?", "이 워크플로를 실행할까요?"),
    confirm: t("Confirm and run", "확인하고 실행"),
  },
  approved: {
    title: t("Approve this deployment?", "이 배포를 승인할까요?"),
    confirm: t("Confirm and approve", "확인하고 승인"),
  },
  rejected: {
    title: t("Deny this deployment?", "이 배포를 거절할까요?"),
    confirm: t("Confirm and deny", "확인하고 거절"),
  },
});
export const targets = (t: Text) =>
  t(
    "The workflow and inputs determine the deployment target. Running it may make changes and incur costs.",
    "실제 배포 대상은 워크플로와 입력값이 결정해요. 실행하면 변경과 비용이 발생할 수 있어요.",
  );
export const limits = (t: Text, provider: string) =>
  t(
    "Up to 100 workflows, 20 recent runs and 20 runs waiting for approval are shown. See {provider} for the rest.",
    "워크플로 최대 100개, 최근 실행·승인 대기 실행은 각각 20개예요. 나머지는 {provider}에서 확인하세요.",
    { provider },
  );
export const reviewAccess = (t: Text) =>
  t("Check approval permissions or waiting conditions", "승인 권한 또는 대기 조건 확인 필요");
export const noApprovals = (t: Text) =>
  t(
    "No environments are waiting for approval in this scope.",
    "조회한 범위에 승인 대기 환경이 없어요.",
  );
export const incomplete = (t: Text) =>
  t("Some approval statuses could not be verified.", "일부 승인 상태를 확인하지 못했어요.");
export const noPermission = (t: Text) =>
  t("You cannot run workflows in this repository.", "저장소 실행 권한이 없어요.");
export const manualRuns = (t: Text) =>
  t(
    "Only workflows with manual triggers are available. Never enter passwords or API keys.",
    "수동 실행을 지원하는 설정만 사용할 수 있어요. 입력값에 비밀번호나 API 키를 넣지 마세요.",
  );
export const auditFailure = (t: Text, provider: string) =>
  t(
    "Check {provider} without resending because the result could not be saved.",
    "결과 기록 저장 실패 — 다시 전송하지 말고 {provider}에서 확인하세요.",
    { provider },
  );
export const readOnly = (t: Text) =>
  t(
    "This device has read-only access. Use a connection with permission to run or approve workflows.",
    "이 기기는 조회 전용이에요. 실행·승인은 실행 권한이 있는 연결에서 할 수 있어요.",
  );
export const desktopOnly = (t: Text) =>
  t(
    "Run or approve workflows in the T2E confirmation dialog on your Mac.",
    "실행·승인은 Mac 티투이 확인창에서 처리할 수 있어요.",
  );
export const taskError = (t: Text, workflows: string) =>
  t("The {workflows} task could not be completed.", "{workflows} 작업을 마치지 못했어요.", {
    workflows,
  });
export const loadError = (t: Text, workflows: string) =>
  t("{workflows} information could not be loaded.", "{workflows} 정보를 불러오지 못했어요.", {
    workflows,
  });
