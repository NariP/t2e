import type { Text } from "@/features/organizations/language";
import { formatDateTime } from "@/lib/format";
import deployment from "../../../src-tauri/declarations/deployment-services.json" with {
  type: "json",
};
import type { Snapshot } from "./deployment-dashboard-policy";
import type { StatusTone } from "./ui/status-badge";
export const states = (t: Text): Record<string, string> => ({
  AVAILABLE: t("Accessible", "접근 가능"),
  ARCHIVED: t("Archived", "보관됨"),
  READY: t("Ready", "준비됨"),
  ERROR: t("Deployment failed", "배포 실패"),
  BUILDING: t("Building", "빌드 중"),
  QUEUED: t("Waiting", "대기"),
  INITIALIZING: t("Preparing", "준비 중"),
  CANCELED: t("Cancel", "취소"),
  RUNNING: t("Running", "실행 중"),
  STOPPED: t("Stop", "중지"),
  TERMINATED: t("Terminated", "종료"),
  TERMINATING: t("Terminating", "종료 중"),
  STOPPING: t("Stopping", "중지 중"),
  STARTING: t("Starting", "시작 중"),
  PROVISIONING: t("Creating", "생성 중"),
  STAGING: t("Preparing", "준비 중"),
  UPDATING: t("Updating", "갱신 중"),
  NOT_READY: t("Not ready", "준비 안 됨"),
  UNKNOWN: t("Needs attention", "확인 필요"),
  NO_EXECUTION_DATA: t("No run data", "실행 정보 없음"),
  SUCCEEDED: t("Run succeeded", "실행 성공"),
  FAILED: t("Run failed", "실행 실패"),
  ACTIVE: t("Active", "활성"),
  DELETE_REQUESTED: t("Pending deletion", "삭제 대기"),
});
export const lastResults = (t: Text) =>
  t("Last tool results · No live monitoring", "최근 도구 조회 결과 · 실시간 모니터링이 아니에요.");
export const emptyChat = (t: Text) =>
  t("No deployments are linked to this chat.", "현재 대화와 연결된 배포 항목이 없어요.");
const providerName = (id: string) =>
  deployment.services.find((s) => s.id === id)?.ui.provider ?? id;
const [provider = "", cloud = "", vendor = ""] = deployment.ui.cliServices.map(providerName);
const platform = providerName(deployment.ui.tokenService);
export const providers = (t: Text) =>
  t(
    "Use a {provider}, {cloud} or {vendor} CLI account or a {platform} token from Accounts & Vault.",
    "계정·금고의 {provider}·{cloud}·{vendor} CLI 계정이나 {platform} 토큰을 사용해요.",
    { provider, cloud, vendor, platform },
  );
export const savedAccounts = (t: Text) =>
  t(
    "View saved deployment accounts in T2E on your Mac.",
    "Mac 티투이 앱에서 저장된 배포 계정을 조회할 수 있어요.",
  );
export const partialList = (t: Text) =>
  t(
    "Only part of the list is shown. Check the console for the full list.",
    "일부 목록만 표시했어요. 전체는 콘솔에서 확인하세요.",
  );
export const connectionError = (t: Text) =>
  t(
    "Check the connection and permissions and try again.",
    "조회하지 못했어요. 연결과 권한을 확인해 주세요.",
  );
export const when = (t: Text, at: string | null) =>
  at
    ? formatDateTime(at, {
        month: "numeric",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      })
    : t("Not checked", "조회 전");
export function emptySnapshotMessage(t: Text, snapshot: Snapshot) {
  if (snapshot.error || snapshot.groups?.some((group) => group.error)) return connectionError(t);
  if (snapshot.checkedAt)
    return t("No items were found in this scope.", "조회한 범위에 항목이 없어요.");
  return t("Refresh to see the current status.", "새로고침하면 실제 상태를 가져와요.");
}
export const overviewError = (t: Text) =>
  t("The deployment status could not be loaded.", "배포 상황을 불러오지 못했어요.");
export const isIssue = (s: Snapshot) =>
  !!s.error || s.groups?.some((g) => !!g.error) || s.rows?.some((r) => r.health === "error");
export const healthTones: Record<string, StatusTone> = {
  healthy: "success",
  progress: "info",
  error: "error",
};
export const lastSuccess = (t: Text, at: string | null) =>
  t("Last successful check {date}", "마지막 성공 {date}", {
    date: when(t, at),
  });
export const lastAttempt = (t: Text, at: string | null) =>
  t("Last attempt {date}", "조회 시도 {date}", {
    date: when(t, at),
  });
