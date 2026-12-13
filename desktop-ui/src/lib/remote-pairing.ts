import { useLayoutEffect, useState } from "react";
import { normalizeRemoteOrganizations } from "./host-commands";
import { RemoteRpcError } from "./workspace";

export function usePairingCode() {
  const code = useState(() => {
    const url = new URL(location.href);
    const hash = new URLSearchParams(url.hash.slice(1));
    const candidate = hash.get("code") ?? url.searchParams.get("code") ?? "";
    return /^[0-9]{8}$/.test(candidate) ? candidate : "";
  });
  useLayoutEffect(() => {
    const url = new URL(location.href);
    const hash = new URLSearchParams(url.hash.slice(1));
    if (!hash.has("code") && !url.searchParams.has("code")) return;
    if (hash.has("code")) {
      hash.delete("code");
      url.hash = hash.toString();
    }
    url.searchParams.delete("code");
    history.replaceState(history.state, "", url);
  }, []);
  return code;
}

export type Identity = { name: string; execute: boolean; expires: number; organizations: string[] };
export async function deviceIdentity(): Promise<Identity> {
  const response = await fetch("/api/command", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ kind: "identity" }),
  });
  if (!response.ok) throw new RemoteRpcError("이 기기의 연결을 확인해 주세요.", response.status);
  const row = await response.json();
  const organizations = normalizeRemoteOrganizations(row);
  return {
    name: row.name ?? organizations.join(", "),
    execute: row.writable === true,
    expires: row.expires,
    organizations,
  };
}
