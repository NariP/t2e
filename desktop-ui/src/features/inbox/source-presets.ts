import { notificationIds, notifications } from "#notification-declarations";
import { type Artifact, type ServiceId, serviceBundle } from "../artifacts/author.ts";
import type { Account } from "../organizations/policy.ts";

export const notificationServices = [
  "slack",
  "googleGmail",
  "googleCalendar",
  "telegram",
  ...notificationIds,
] as const satisfies readonly ServiceId[];

type Provider = (typeof notificationServices)[number];

export const providerServices: Record<string, string> = {
  googleCalendar: "calendar",
  googleGmail: "gmail",
  slack: "slack",
  ...Object.fromEntries(notifications.map((d) => [d.id, d.inboxService])),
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

function connectorId(item: SourceConnectorOption) {
  const m = item.bundle.manifest;
  return m.service ?? m.provider;
}

export function buildNotificationConnectorOptions(installed: Artifact[]): SourceConnectorOption[] {
  const connectors = installed.filter(({ bundle: { manifest } }) => {
    if (manifest.kind !== "connector") return false;
    const id = manifest.service ?? manifest.provider;
    return !id || Object.hasOwn(providerServices, id);
  });
  const options: SourceConnectorOption[] = [];
  for (const provider of notificationServices) {
    const matches = connectors.filter((item) => connectorId(item) === provider);
    if (matches.length) options.push(...matches);
    else
      options.push({
        id: `${PRESET_ID_PREFIX}${provider}`,
        revision: 0,
        bundle: serviceBundle(provider),
      } satisfies PresetArtifact);
  }
  return options.concat(connectors.filter((item) => !connectorId(item)));
}

export function selectedConnector(options: SourceConnectorOption[], id: string) {
  const provider = presetServiceId(id);
  const item = options.find((option) =>
    provider ? connectorId(option) === provider : option.id === id,
  );
  if (!item?.bundle.manifest.service) return item;
  const manifest = { ...item.bundle.manifest };
  Object.defineProperty(manifest, "provider", { value: manifest.service, enumerable: false });
  return { ...item, bundle: { ...item.bundle, manifest } };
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
  ...Object.fromEntries(
    notifications.flatMap((d) =>
      d.ask
        .filter((field) => field.key === "target")
        .map((field) => [d.inboxService, { placeholder: field.placeholder, ...field.guide }]),
    ),
  ),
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
