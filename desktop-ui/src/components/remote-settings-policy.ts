import type { Text } from "@/features/organizations/language";
import { formatDate } from "@/lib/format";
import { tagLabel } from "@/lib/orgs";
import type { Project } from "@/lib/workspace";

export type RemoteDevice = {
  id: string;
  name: string;
  projects: string[];
  organizations?: string[];
  execute: boolean;
  expires: number;
  expired: boolean;
};

export type RemoteStatus = {
  pendingCodeId: string | null;
  externalEnabled?: boolean;
  externalUrl?: string | null;
  externalRestoreOnLaunch?: boolean;
  externalRestoreError?: string | null;
  enabled: boolean;
  restoreOnLaunch: boolean;
  listening: boolean;
  url: string | null;
  localUrl: string;
  error: string | null;
  devices: RemoteDevice[];
};

export function toggleOrganization(selected: string[], id: string, on: boolean) {
  if (!on) return selected.filter((item) => item !== id);
  return selected.includes(id) ? selected : [...selected, id];
}

export function pairingHelp(
  t: Text,
  status: RemoteStatus | null,
  hasSelection: boolean,
  nativeWorkspace: boolean,
) {
  if (!nativeWorkspace)
    return t(
      "Codes can be made in the installed Mac app.",
      "코드는 설치된 Mac 앱에서 만들 수 있어요.",
    );
  if (!status) return t("Checking remote access…", "원격 연결 상태 확인 중…");
  if (!status.enabled && !status.externalEnabled)
    return t(
      "Turn on remote access or external connection first.",
      "먼저 원격 연결이나 외부 연결을 켜 주세요.",
    );
  if (!hasSelection)
    return t(
      "Choose the organizations to share above to make a code.",
      "위에서 공유할 조직을 선택하면 코드를 만들 수 있어요.",
    );
  return t("A code works once, within 5 minutes.", "코드는 5분 동안 한 번만 사용할 수 있어요.");
}

export function restoreLabel(t: Text) {
  return t("Start remote access when the app opens", "앱을 열 때 원격 연결 자동 시작");
}

export function restoreHelp(t: Text, status: RemoteStatus | null) {
  if (status?.restoreOnLaunch)
    return t(
      "When the app opens again, remote access turns back on at the same address.",
      "앱을 다시 열면 같은 주소로 원격 연결을 다시 켜요.",
    );
  if (status?.enabled)
    return t(
      "When the app opens again, remote access starts turned off.",
      "앱을 다시 열면 원격 연결이 꺼진 채로 시작해요.",
    );
  return t(
    "Turning on remote access also turns on automatic start.",
    "원격 연결을 켜면 자동 시작도 함께 켜져요.",
  );
}

export function remoteToggleLabel(t: Text, enabled: boolean) {
  return enabled
    ? t("Turn off remote access", "원격 연결 끄기")
    : t("Turn on remote access", "원격 연결 켜기");
}

export function remoteExecuteHelp(t: Text, execute: boolean) {
  return execute
    ? t(
        "Connected devices can request, approve and edit tasks.",
        "연결한 기기에서 작업을 요청하고, 승인하거나 수정할 수 있어요.",
      )
    : t(
        "Off means view only. On lets remote devices request and approve tasks.",
        "끄면 조회 전용, 켜면 원격에서 작업 요청과 승인이 가능합니다.",
      );
}

export function devicePermission(t: Text, device: RemoteDevice) {
  if (device.expired) return t("Expired", "만료됨");
  return device.execute ? t("Can run", "실행 허용") : t("View only", "조회 전용");
}

export function deviceScope(t: Text, device: RemoteDevice, projects: Project[]) {
  if (device.organizations?.length)
    return t("{names} · Whole organization", "{names} · 조직 전체", {
      names: device.organizations.map(tagLabel).join(", "),
    });
  const names = device.projects.map(
    (id) => projects.find((p) => p.id === id)?.name || t("Removed project", "제거된 프로젝트"),
  );
  return t("{names} · Chosen projects", "{names} · 개별 프로젝트", { names: names.join(", ") });
}

export function pairingMetaText(t: Text, device: RemoteDevice, projects: Project[]) {
  return t(
    "{permission} · {scope} · Until {date} (extended when used)",
    "{permission} · {scope} · {date}까지 (사용 시 자동 연장)",
    {
      permission: devicePermission(t, device),
      scope: deviceScope(t, device, projects),
      date: formatDate(device.expires * 1000),
    },
  );
}
