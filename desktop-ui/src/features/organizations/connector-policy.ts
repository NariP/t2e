import type { GenerationKey } from "../../lib/ipc.generated.ts";
import { type Directory, decideKey } from "./policy.ts";

export type BindingContext = GenerationKey;
export interface ConnectorBinding extends BindingContext {
  service: string;
  keyId?: string;
}
export type ConnectorChoice =
  | { kind: "ready"; id: string }
  | { kind: "choose"; ids: string[]; service: string }
  | { kind: "anonymous" | "unbound" | "unavailable" };

function sameInstall(binding: ConnectorBinding, where: BindingContext) {
  return binding.connectorId === where.connectorId && binding.org === where.org;
}

export function connectorOrigin(input: string) {
  const url = new URL(input);
  if (url.protocol !== "https:" || url.username || url.password)
    throw new Error("Choose a credential-free HTTPS connector.");
  return url.origin;
}

export function bindConnector(
  s: Directory,
  ref: BindingContext,
  service: string,
  keyId?: string,
): Directory {
  if (!ref.connectorId.trim() || !s.organizations.some((o) => o.id === ref.org))
    throw new Error("Choose a connector and organization.");
  const origin = connectorOrigin(ref.origin);
  if (decideKey(s, ref.org, service, keyId).kind === "unavailable")
    throw new Error("No available account for this service.");
  const binding: ConnectorBinding = {
    connectorId: ref.connectorId,
    org: ref.org,
    origin,
    service,
    keyId,
  };
  return {
    ...s,
    connectorBindings: [
      ...(s.connectorBindings ?? []).filter((row) => !sameInstall(row, ref)),
      binding,
    ],
  };
}

export function forgetBinding(s: Directory, ref: BindingContext): Directory {
  return {
    ...s,
    connectorBindings: (s.connectorBindings ?? []).filter((row) => !sameInstall(row, ref)),
  };
}

export function resolveConnectorKey(
  s: Directory,
  ref: BindingContext,
  requiresAuth: boolean,
): ConnectorChoice {
  const saved = s.connectorBindings?.find((b) => sameInstall(b, ref));
  if (!saved) return { kind: requiresAuth ? "unbound" : "anonymous" };
  let origin: string;
  try {
    origin = connectorOrigin(ref.origin);
  } catch {
    return { kind: "unavailable" };
  }
  if (origin !== saved.origin) return { kind: "unavailable" };
  const choice = decideKey(s, ref.org, saved.service, saved.keyId);
  return choice.kind === "choose" ? { ...choice, service: saved.service } : choice;
}
