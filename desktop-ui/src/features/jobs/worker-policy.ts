import type { Connector } from "../../lib/connector-spec.ts";
import type { DiscoveredHost, Location } from "./worker.ts";

export const DIRECT_WORKER_SOURCE = "direct";
export const MANUAL_HOST_OPTION = "__manual__";
const directLabel = "직접 연결";

export function cloudWorkerConnectors(items: readonly Connector[]): Connector[] {
  return items.filter((item) => item.workerSource === true);
}

export function workerConnectorOptions(items: readonly Connector[]) {
  return [
    { value: DIRECT_WORKER_SOURCE, label: directLabel },
    ...cloudWorkerConnectors(items).map(({ id, name }) => ({ value: id, label: name })),
  ];
}

export function discoveredHostOptions(hosts: readonly DiscoveredHost[]) {
  if (!hosts.length) return [];
  return [
    ...hosts.map(({ alias, label }) => ({ value: alias, label: label || alias })),
    { value: MANUAL_HOST_OPTION, label: "직접 입력 (고급)" },
  ];
}

type Source = Pick<Location, "connectorId" | "accountId">;

export function formatWorkerSource(
  { connectorId, accountId }: Source,
  items: readonly Connector[],
) {
  if (!connectorId || connectorId === DIRECT_WORKER_SOURCE) return directLabel;
  const name = items.find((item) => item.id === connectorId)?.name ?? connectorId;
  return accountId ? `${name} · ${accountId}` : name;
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
