import type { ConnectorBinding } from "./connector-policy.ts";
import type { GitSettings } from "./git-policy.ts";
export const personalId = "personal";
export const organizationColors = [
  "#487b69",
  "#5971a7",
  "#ad714c",
  "#816299",
  "#a2556d",
  "#498597",
] as const;

export interface Organization {
  id: string;
  name: string;
  color: string;
}

export interface ScopedResource {
  id: string;
  label: string;
  owner: string;
  scope: string[];
}

export interface Account extends ScopedResource {
  identity?: string;
  serviceScope?: string;
  connectionKind?: string;
  archived?: boolean;
  needsReconnect?: boolean;
  secretRef?: string;
  kind?: "api-key" | "password" | "oauth" | "session";
  service: string;
}

export interface KeyDefault {
  org: string;
  service: string;
  account: string;
}

export interface Directory {
  git?: GitSettings;
  connectorBindings?: ConnectorBinding[];
  organizations: Organization[];
  accounts: Account[];
  defaults: KeyDefault[];
  current: string | null;
}

export function emptyDirectory(): Directory {
  return {
    organizations: [{ id: personalId, name: "Personal", color: organizationColors[0] }],
    current: null,
    accounts: [],
    defaults: [],
  };
}

function requireOrg(s: Directory, org: string) {
  if (!s.organizations.some((row) => row.id === org)) throw new Error("Unknown organization.");
}

function organization(s: Directory, id: string, name: string, color: string): Organization {
  const trimmed = name.trim();
  if (!id.trim() || !trimmed || trimmed.length > 120)
    throw new Error("Enter an organization name (up to 120 characters).");
  if (!/^#[0-9a-f]{6}$/i.test(color)) throw new Error("Choose a valid color.");
  if (
    s.organizations.some((row) => row.id !== id && row.name.toLowerCase() === trimmed.toLowerCase())
  )
    throw new Error("That organization name is already in use.");
  return { id, name: trimmed, color };
}

export function addOrganization(s: Directory, id: string, name: string): Directory {
  if (s.organizations.some((row) => row.id === id))
    throw new Error("Organization ID already exists.");
  const row = organization(
    s,
    id,
    name,
    organizationColors[s.organizations.length % organizationColors.length] ?? organizationColors[0],
  );
  return { ...s, organizations: [...s.organizations, row] };
}

export function changeOrganization(
  s: Directory,
  id: string,
  name: string,
  color: string,
): Directory {
  requireOrg(s, id);
  const row = organization(s, id, name, color);
  return { ...s, organizations: s.organizations.map((org) => (org.id === id ? row : org)) };
}

export function setCurrent(s: Directory, id: string | null): Directory {
  if (id !== null) requireOrg(s, id);
  return s.current === id ? s : { ...s, current: id };
}

export function initialOwner(kind: "bot" | "project" | "account", current: string | null) {
  if (kind === "account") return current;
  return current ?? personalId;
}

export function saveAccount(s: Directory, account: Account): Directory {
  requireOrg(s, account.owner);
  const scope = [...new Set(account.scope)];
  for (const org of scope) requireOrg(s, org);
  const row: Account = {
    id: account.id.trim(),
    label: account.label.trim(),
    service: account.service.trim(),
    owner: account.owner,
    archived: account.archived ?? false,
    needsReconnect: account.needsReconnect ?? false,
    kind: account.kind ?? "api-key",
    ...(account.identity ? { identity: account.identity } : {}),
    ...(account.serviceScope ? { serviceScope: account.serviceScope } : {}),
    ...(account.connectionKind ? { connectionKind: account.connectionKind } : {}),
    ...(account.secretRef ? { secretRef: account.secretRef } : {}),
    scope,
  };
  if (!row.id || !row.label || !row.service)
    throw new Error("Account reference, label and service are required.");
  const exists = s.accounts.some((item) => item.id === row.id);
  const accounts = exists
    ? s.accounts.map((item) => (item.id === row.id ? row : item))
    : [...s.accounts, row];
  const defaults = s.defaults.filter(
    (item) =>
      item.account !== row.id ||
      (!row.archived &&
        !row.needsReconnect &&
        row.scope.includes(item.org) &&
        row.service === item.service),
  );
  return { ...s, accounts, defaults };
}

export function setArchived(s: Directory, id: string, archived: boolean): Directory {
  const item = s.accounts.find((row) => row.id === id);
  if (!item) throw new Error("Unknown account.");
  return saveAccount(s, { ...item, archived });
}

export type KeyChoice =
  | { kind: "ready"; id: string }
  | { kind: "choose"; ids: string[] }
  | { kind: "unavailable" };

export function decideKey(s: Directory, org: string, service: string, keyId?: string): KeyChoice {
  if (!s.organizations.some((item) => item.id === org)) return { kind: "unavailable" };
  const ids = s.accounts
    .filter(
      (row) =>
        !row.archived && !row.needsReconnect && row.service === service && row.scope.includes(org),
    )
    .map((row) => row.id);
  if (keyId !== undefined)
    return ids.includes(keyId) ? { kind: "ready", id: keyId } : { kind: "unavailable" };
  const preferred = s.defaults.find((row) => row.org === org && row.service === service);
  if (preferred && ids.includes(preferred.account)) return { kind: "ready", id: preferred.account };
  if (ids.length === 1 && ids[0] !== undefined) return { kind: "ready", id: ids[0] };
  return ids.length ? { kind: "choose", ids } : { kind: "unavailable" };
}

export function rememberKey(
  s: Directory,
  org: string,
  service: string,
  account: string,
): Directory {
  if (decideKey(s, org, service, account).kind !== "ready")
    throw new Error("This account is outside the permitted scope.");
  return {
    ...s,
    defaults: [
      ...s.defaults.filter((row) => row.org !== org || row.service !== service),
      { org, service, account },
    ],
  };
}

export function listCandidates<T extends ScopedResource>(
  resources: T[],
  org: string,
  label: string,
  includeShared = false,
): T[] {
  const visible = resources.filter((row) => row.scope.includes(org) && row.label === label);
  const owned = visible.filter((row) => row.owner === org);
  return includeShared ? visible : owned;
}

export interface RequestScope {
  current: string | null;
  targets?: string[];
  actorScope: readonly string[];
  connectorScope: readonly string[];
  service: string;
  keyId?: string;
}

export function resolveTargets(s: Directory, request: RequestScope) {
  const known = s.organizations.map((org) => org.id);
  if (request.targets?.length)
    return { kind: "targets" as const, ids: [...new Set(request.targets)] };
  if (request.current !== null) return { kind: "targets" as const, ids: [request.current] };
  return {
    kind: "choose-organization" as const,
    ids: known.filter(
      (id) => request.actorScope.includes(id) && request.connectorScope.includes(id),
    ),
  };
}

type ExecutionResult =
  | { org: string; kind: "sent" | "denied" | "unavailable" }
  | { org: string; kind: "choose"; ids: string[] };
type Read<T> = () => T | Promise<T>;

export async function dispatchScoped(
  read: Read<Directory>,
  request: RequestScope | Read<RequestScope>,
  send: (org: string, account: string) => Promise<void>,
) {
  const context = typeof request === "function" ? request : () => request;
  const initial = await context();
  const targets = resolveTargets(await read(), initial);
  if (targets.kind === "choose-organization") return targets;
  const results: ExecutionResult[] = [];
  for (const org of targets.ids) {
    const live = await context();
    const s = await read();
    if (
      !s.organizations.some((row) => row.id === org) ||
      !live.actorScope.includes(org) ||
      !live.connectorScope.includes(org)
    ) {
      results.push({ org, kind: "denied" });
      continue;
    }
    const choice = decideKey(s, org, live.service, live.keyId);
    if (choice.kind !== "ready") {
      results.push({ org, ...choice });
      continue;
    }
    await send(org, choice.id);
    results.push({ org, kind: "sent" });
  }
  return { kind: "dispatched" as const, results };
}

export function applyAccountEdit(
  s: Directory,
  previous: Account | undefined,
  shownOrganizations: string[],
  next: Account,
): Directory {
  if (
    previous?.kind === "session" &&
    (next.kind !== previous.kind ||
      next.service !== previous.service ||
      next.secretRef !== previous.secretRef ||
      Boolean(next.needsReconnect) !== Boolean(previous.needsReconnect))
  )
    throw Error("Reconnect this managed account with its provider.");
  const current = s.accounts.find((a) => a.id === next.id);
  if (!previous) {
    if (current) throw Error("Account changed. Reopen its settings.");
    return saveAccount(s, next);
  }
  if (
    !current ||
    current.label !== previous.label ||
    current.service !== previous.service ||
    current.owner !== previous.owner ||
    current.secretRef !== previous.secretRef ||
    current.archived !== previous.archived ||
    current.needsReconnect !== previous.needsReconnect ||
    current.kind !== previous.kind
  )
    throw Error("Account changed. Reopen its settings.");
  const oldShown = current.scope.filter((id) => shownOrganizations.includes(id));
  if (
    oldShown.length !== previous.scope.length ||
    oldShown.some((id) => !previous.scope.includes(id))
  )
    throw Error("Account scope changed. Reopen its settings.");
  const hidden = current.scope.filter((id) => !shownOrganizations.includes(id));
  return saveAccount(s, { ...next, scope: [...next.scope, ...hidden] });
}
