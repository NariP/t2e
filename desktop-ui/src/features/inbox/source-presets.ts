import { type Artifact, type ServiceId, serviceBundle } from "../artifacts/author.ts";
import type { Account } from "../organizations/policy.ts";

export const notificationServices = [
  "slack",
  "googleGmail",
  "googleCalendar",
  "telegram",
  "notion",
  "figma",
] as const satisfies readonly ServiceId[];

type Provider = (typeof notificationServices)[number];

export const providerServices: Record<string, string> = {
  googleCalendar: "calendar",
  googleGmail: "gmail",
  slack: "slack",
  notion: "notion",
  figma: "figma",
  telegram: "telegram",
};

export const PRESET_ID_PREFIX = "preset:";
export type PresetArtifact = Pick<Artifact, "bundle"> & {
  id: `preset:${Provider}`;
  revision: 0;
};
export type SourceConnectorOption = Artifact | PresetArtifact;

export function presetServiceId(id: string) {
  return notificationServices.find((provider) => id === PRESET_ID_PREFIX + provider);
}

export function buildNotificationConnectorOptions(installed: Artifact[]): SourceConnectorOption[] {
  const connectors = installed.filter(({ bundle: { manifest } }) => {
    if (manifest.kind !== "connector") return false;
    return !manifest.provider || Object.hasOwn(providerServices, manifest.provider);
  });
  const options: SourceConnectorOption[] = [];
  for (const provider of notificationServices) {
    const matches = connectors.filter((item) => item.bundle.manifest.provider === provider);
    if (matches.length) options.push(...matches);
    else
      options.push({
        id: `${PRESET_ID_PREFIX}${provider}`,
        revision: 0,
        bundle: serviceBundle(provider),
      } satisfies PresetArtifact);
  }
  return options.concat(connectors.filter((item) => !item.bundle.manifest.provider));
}

export function selectedConnector(options: SourceConnectorOption[], id: string) {
  const provider = presetServiceId(id);
  if (provider) return options.find((item) => item.bundle.manifest.provider === provider);
  return options.find((item) => item.id === id);
}

export const serviceOptions = ["generic", ...Object.values(providerServices)].map((value) => ({
  value,
  label: value,
}));

export function sourceActions(item: SourceConnectorOption | undefined) {
  const actions = item?.bundle.manifest.actions ?? [];
  const options = (operation: "read" | "create") =>
    actions.filter((a) => a.operation === operation).map((a) => ({ value: a.id, label: a.title }));
  return { reads: options("read"), replies: options("create") };
}

const targets: Record<string, { placeholder: string; ko: string; en: string }> = {
  slack: {
    placeholder: "C01234567",
    ko: "채널 ID를 입력하거나 비워 두면 멘션과 DM을 모아요.",
    en: "Enter a channel ID or leave it blank for mentions and direct messages.",
  },
  notion: {
    placeholder: "8288c24c-fb91-44bb-a637-c055110f74b5",
    ko: "댓글을 가져올 Notion 페이지 또는 블록 ID를 입력해 주세요.",
    en: "Enter the Notion page or block ID for comments.",
  },
  figma: {
    placeholder: "AbCdEf123456",
    ko: "댓글을 가져올 Figma 파일 키를 입력해 주세요.",
    en: "Enter the Figma file key for comments.",
  },
};

export function serviceRequiresTarget(service: string) {
  return Object.hasOwn(targets, service);
}

export function targetGuide(service: string) {
  return serviceRequiresTarget(service) ? targets[service] : undefined;
}

const aliases: Record<string, string[]> = {
  gmail: ["gmail", "google-gmail"],
  calendar: ["calendar", "google-calendar"],
};

function matchesService(account: Account, org: string, provider: string) {
  if (account.archived || !account.scope.includes(org)) return false;
  const service = providerServices[provider] ?? provider;
  return aliases[service]?.includes(account.service) ?? account.service === service;
}

export function hasActiveAccountForService(accounts: Account[], org: string, service: string) {
  return accounts.some((a) => !a.needsReconnect && matchesService(a, org, service));
}

export function hasReconnectAccountForService(accounts: Account[], org: string, service: string) {
  return accounts.some((a) => a.needsReconnect && matchesService(a, org, service));
}

export function sourceAccounts(
  accounts: Account[],
  org: string,
  service: string,
  boundId?: string,
) {
  return accounts.filter((a) => {
    if (a.archived || a.needsReconnect || !a.scope.includes(org)) return false;
    return service === "generic" || a.id === boundId || matchesService(a, org, service);
  });
}

export function accountGuide(
  accounts: Account[],
  org: string,
  service: string,
  language: "en" | "ko",
) {
  if (!serviceRequiresTarget(service) || hasActiveAccountForService(accounts, org, service))
    return "";
  if (hasReconnectAccountForService(accounts, org, service)) {
    return language === "ko"
      ? "이관된 계정이 있어요. 계정·금고에서 키를 다시 입력하면 바로 연결할 수 있어요."
      : "Re-enter the migrated account key in Accounts & Vault to reconnect.";
  }
  return language === "ko"
    ? "계정·금고에 이 서비스의 API 키를 등록해 주세요."
    : "Add an API key for this service in Accounts & Vault.";
}
