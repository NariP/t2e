import type { Language, Text } from "@/features/organizations/language";
import pipelines from "../../../src-tauri/declarations/release-pipelines.json" with {
  type: "json",
};
import type { StatusTone } from "./ui/status-badge";

type Copy = Record<Language, string>;
type Confirmation = { title: Copy; confirm: Copy };
type State = { label: Copy; tone: StatusTone };
type Release = {
  kind: string;
  providerLabel: string;
  accountLabel: string;
  workflowsLabel?: string;
  maxReasonLength?: number;
};
type ReleaseRequest = { action: keyof typeof pipelines.actions; approve?: boolean };

const services: Partial<Record<string, Release>> = pipelines.releases;
const states = pipelines.states as Partial<Record<string, State>>;
const confirmations: Record<
  ReleaseRequest["action"],
  Confirmation | { approve: Confirmation; deny: Confirmation }
> = pipelines.actions;

export const releaseService = (id: string) => services[id];

export function releaseConfirmation(request: ReleaseRequest, language: Language) {
  const declared = confirmations[request.action];
  const decision = request.approve ? "approve" : "deny";
  const copy = "title" in declared ? declared : declared[decision];
  return { title: copy.title[language], confirm: copy.confirm[language] };
}

export function releaseState(
  value: string | null,
  language: Language,
): { label: string | null; tone: StatusTone } {
  const state = states[value ?? ""];
  return state
    ? { label: state.label[language], tone: state.tone }
    : { label: value, tone: "neutral" };
}

export const readOnly = (t: Text) =>
  t(
    "This connection is read-only. Approve on a device with permission to run deployments.",
    "조회 전용 연결이에요. 실행 권한이 있는 기기에서 승인할 수 있어요.",
  );
export const releaseError = (t: Text) =>
  t("The release operation could not be completed.", "릴리스 작업을 마치지 못했어요.");
export const releaseLoadError = (t: Text) =>
  t("Release information could not be loaded.", "릴리스 정보를 불러오지 못했어요.");
export const domain = (t: Text) =>
  t("Point the domain to the selected production deployment", "선택한 운영 배포로 도메인 변경");
export const warning = (t: Text) =>
  t(
    "Review the target before running this once. It may affect production and costs.",
    "아래 대상에 한 번 실행해요. 운영 서비스와 비용에 영향을 줄 수 있으니 확인해 주세요.",
  );
export const noStages = (t: Text) =>
  t("No stages are waiting for manual approval.", "수동 승인 대기 단계가 없어요.");
export const noPipelines = (t: Text, workflows: string) =>
  t(
    "This compartment has no deployment pipelines. For services deployed through {workflows}, run the workflow there.",
    "이 컴파트먼트에 배포 파이프라인이 없어요. 기존 {workflows}로 배포하는 서비스는 {workflows}에서 실행해 주세요.",
    { workflows },
  );
export const pipeline = (t: Text, vendor: string) =>
  t(
    "This runs an {vendor} DevOps deployment pipeline with the registered defaults and artifacts. It does not restart the VM.",
    "등록된 기본 인자와 아티팩트로 실행해요. VM 재시작이 아닌 {vendor} DevOps 파이프라인 배포입니다.",
    { vendor },
  );
export const auditFailure = (t: Text) =>
  t(
    "Check the console without resending because the result could not be saved.",
    "결과 기록 저장 실패. 재전송하지 말고 콘솔을 확인해 주세요.",
  );
export const session = (t: Text, vendor: string) =>
  t(
    "This {vendor} sign-in is temporary. When it expires, verify your identity again on your Mac. Add an API signing key profile to sign in less often.",
    "{vendor} 임시 로그인 연결이에요. 만료되면 Mac에서 2차 인증이 필요해요. API 서명 키 프로필을 등록하면 반복 로그인을 줄일 수 있어요.",
    { vendor },
  );
export const latestSource = (t: Text) =>
  t(
    "Use the latest commit on the branch when redeploying",
    "재배포 시 해당 브랜치의 최신 커밋 사용",
  );
export const redeploy = (t: Text) =>
  t(
    "Redeploy the selected version or apply it to the live service.",
    "선택한 버전을 다시 배포하거나 실제 서비스에 적용해요.",
  );
