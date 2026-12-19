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
  status: RemoteStatus | null,
  hasSelection: boolean,
  nativeWorkspace: boolean,
) {
  if (!nativeWorkspace) return "코드는 설치된 Mac 앱에서 만들 수 있어요.";
  if (!status) return "원격 연결 상태 확인 중…";
  if (!status.enabled) return "먼저 원격 연결을 켜 주세요.";
  if (!hasSelection) return "위에서 공유할 조직을 선택하면 코드를 만들 수 있어요.";
  return "코드는 5분 동안 한 번만 사용할 수 있어요.";
}

export function restoreHelp(status: RemoteStatus | null) {
  if (status?.restoreOnLaunch) return "앱을 다시 열면 같은 주소로 원격 연결을 다시 켜요.";
  if (status?.enabled) return "앱을 다시 열면 원격 연결이 꺼진 채로 시작해요.";
  return "원격 연결을 켜면 자동 시작도 함께 켜져요.";
}

export function devicePermission(device: RemoteDevice) {
  if (device.expired) return "만료됨";
  return device.execute ? "실행 허용" : "조회 전용";
}

export function deviceScope(device: RemoteDevice, projects: Project[]) {
  if (device.organizations?.length)
    return `${device.organizations.map(tagLabel).join(", ")} · 조직 전체`;
  const names = device.projects.map(
    (id) => projects.find((p) => p.id === id)?.name || "제거된 프로젝트",
  );
  return `${names.join(", ")} · 개별 프로젝트`;
}

export function pairingMetaText(device: RemoteDevice, projects: Project[]) {
  return `${devicePermission(device)} · ${deviceScope(device, projects)} · ${formatDate(device.expires * 1000)}까지 (사용 시 자동 연장)`;
}
