import type { Text } from "@/features/organizations/language";
export const regionNames = (t: Text): Record<string, string> => ({
  global: t("Global", "공용"),
  "asia-northeast3": t("Seoul", "서울"),
  "asia-northeast1": t("Tokyo", "도쿄"),
  "asia-northeast2": t("Osaka", "오사카"),
  "asia-east1": t("Taiwan", "대만"),
  "asia-east2": t("Hong Kong", "홍콩"),
  "asia-southeast1": t("Singapore", "싱가포르"),
  "us-central1": t("Iowa", "아이오와"),
  "us-west1": t("Oregon", "오리건"),
  "europe-west1": t("Belgium", "벨기에"),
});
export const denyWarning = (t: Text) =>
  t(
    "This build will not run and you may need a new build to reverse this decision.",
    "이 빌드는 실행되지 않아요. 되돌리려면 새 빌드가 필요할 수 있어요.",
  );
export const warning = (t: Text) =>
  t(
    "Check the project and commit because the configured build and deployment may start.",
    "설정된 빌드·배포가 시작될 수 있어요. 프로젝트와 커밋을 확인해 주세요.",
  );
export const limit = (t: Text, consoleName: string) =>
  t(
    "Showing up to 50 builds. See the {consoleName} console for the rest.",
    "최대 50개를 표시했어요. 나머지는 {consoleName} 콘솔에서 확인해 주세요.",
    { consoleName },
  );
export const processed = (t: Text) =>
  t(
    "Check the result in the console before sending again because this build was already submitted.",
    "이 빌드는 이미 처리 시도했어요. 중복 전송하지 않도록 콘솔에서 결과를 확인해 주세요.",
  );
export const empty = (t: Text) =>
  t(
    "No builds are waiting for approval in this region.",
    "이 리전에 승인 대기 중인 빌드가 없어요.",
  );
export const permission = (t: Text, service: string) =>
  t(
    "Check the {service} Approver role because this account cannot approve builds.",
    "현재 계정에는 승인 권한이 없어요. {service} Approver 권한을 확인해 주세요.",
    { service },
  );
export const auditFailure = (t: Text) =>
  t(
    "Check the console without resending because the result could not be saved.",
    "결과 기록 저장을 완료하지 못했어요. 재전송하지 말고 콘솔을 확인해 주세요.",
  );
export const checking = (t: Text) =>
  t("Checking pending builds and account permissions…", "대기 빌드와 계정 권한 확인 중…");
export const scope = (t: Text) =>
  t(
    "Only the chosen region is checked. Approval may start the configured build and deployment and incur costs.",
    "선택한 리전만 조회해요. 승인하면 설정된 빌드·배포가 실행되고 비용이 발생할 수 있어요.",
  );
export const approvalError = (t: Text, service: string) =>
  t("The {service} approval could not be processed.", "{service} 승인을 처리하지 못했어요.", {
    service,
  });
export const desktopOnly = (t: Text) =>
  t(
    "Approve or deny builds in the T2E confirmation dialog on your Mac.",
    "승인·거절은 Mac 티투이의 확인창에서 처리할 수 있어요.",
  );
export const loadError = (t: Text, service: string) =>
  t("{service} information could not be loaded.", "{service} 정보를 불러오지 못했어요.", {
    service,
  });
export const regionLoadError = (t: Text, service: string) =>
  t("The {service} region list could not be loaded.", "{service} 지역 목록을 불러오지 못했어요.", {
    service,
  });
