import type { Connector } from "../../lib/connector-spec.ts";
import type { Text } from "../../lib/translation.ts";
import type { Artifact } from "../artifacts/author.ts";
import type { DiscoveredHost, Location } from "./worker.ts";

export const DIRECT_WORKER_SOURCE = "direct";
export const MANUAL_HOST_OPTION = "__manual__";
const directLabel = (t: Text) => t("Direct connection", "직접 연결");

export type WorkerAccount = {
  id: string;
  service: string;
  label: string;
  archived?: boolean;
  needsReconnect?: boolean;
};

export function cloudWorkerConnectors(items: readonly Connector[]): Connector[] {
  return items.filter((item) => item.workerSource === true);
}

export function mergeWorkerSourceConnectors(
  catalog: readonly Connector[],
  artifacts: readonly Artifact[],
): Connector[] {
  const merged = [...catalog];
  const seen = new Set(merged.map((item) => item.id));
  for (const artifact of artifacts) {
    const manifest = artifact.bundle.manifest;
    if (manifest.kind !== "connector" || manifest.workerSource !== true) continue;
    const id = manifest.packageId;
    if (!id || seen.has(id)) continue;
    seen.add(id);
    merged.push({
      schemaVersion: 1,
      id,
      name: manifest.name,
      adapter: "api-key",
      url: manifest.baseUrl ?? "https://example.invalid",
      workerSource: true,
      capabilities: [],
    });
  }
  return merged;
}

export function workerConnectorOptions(t: Text, items: readonly Connector[]) {
  return [
    { value: DIRECT_WORKER_SOURCE, label: directLabel(t) },
    ...cloudWorkerConnectors(items).map(({ id, name }) => ({ value: id, label: name })),
  ];
}

export function workerAccountOptions(
  accounts: readonly WorkerAccount[],
  connectorId: string,
  noneLabel: string,
) {
  const matching = accounts.filter(
    (item) => !item.archived && !item.needsReconnect && item.service === connectorId,
  );
  return [
    { value: "", label: noneLabel },
    ...matching.map((item) => ({ value: item.id, label: item.label || item.id })),
  ];
}

export function discoveredHostOptions(t: Text, hosts: readonly DiscoveredHost[]) {
  if (!hosts.length) return [];
  return [
    ...hosts.map(({ alias, label }) => ({ value: alias, label: label || alias })),
    { value: MANUAL_HOST_OPTION, label: t("Enter manually (advanced)", "직접 입력 (고급)") },
  ];
}

type Source = Pick<Location, "connectorId" | "accountId">;

export function formatWorkerSource(
  t: Text,
  { connectorId, accountId }: Source,
  items: readonly Connector[],
  accounts: readonly WorkerAccount[] = [],
) {
  if (!connectorId || connectorId === DIRECT_WORKER_SOURCE) return directLabel(t);
  const name = items.find((item) => item.id === connectorId)?.name ?? connectorId;
  if (!accountId) return name;
  const accountLabel = accounts.find((item) => item.id === accountId)?.label || accountId;
  return `${name} · ${accountLabel}`;
}

export function buildWorkerConnectPayload({
  organization,
  name,
  alias,
  connectorId,
  accountId,
}: Source & { organization: string; name: string; alias: string }) {
  const request = { kind: "connect", organization, name, alias };
  const connector = connectorId?.trim();
  if (!connector || connector === DIRECT_WORKER_SOURCE) return request;
  const account = accountId?.trim();
  return { ...request, connectorId: connector, ...(account && { accountId: account }) };
}
