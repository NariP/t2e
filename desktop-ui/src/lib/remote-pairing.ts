import { useLayoutEffect, useState } from "react";
import { errorMessage } from "./error-text";
import { normalizeRemoteOrganizations } from "./host-commands";
import { organizationName } from "./orgs";
import { writeStored } from "./stored";
import { RemoteRpcError, remoteCall, remoteFetch } from "./workspace";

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

type Directory = { id: string; name: string }[];
export type Identity = {
  directory: Directory;
  name: string;
  execute: boolean;
  expires: number;
  organizations: string[];
};
export async function deviceIdentity(): Promise<Identity> {
  const [response, rows] = await Promise.all([
    remoteFetch(
      "/api/command",
      {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "identity" }),
      },
      10000,
    ),
    remoteCall<Directory>("organizations"),
  ]);
  if (!response.ok) throw new RemoteRpcError("이 기기의 연결을 확인해 주세요.", response.status);
  const row = await response.json();
  const organizations = normalizeRemoteOrganizations(row);
  const directory = organizations.map((id) => ({ id, name: organizationName(id, rows) }));
  return {
    directory,
    name: row.name || directory.map((row) => row.name).join(", "),
    execute: row.writable === true,
    expires: row.expires,
    organizations,
  };
}

export function updateLocation(project: string, session = "") {
  const url = new URL(location.href);
  if (project) url.searchParams.set("project", project);
  else url.searchParams.delete("project");
  if (session) url.searchParams.set("session", session);
  else url.searchParams.delete("session");
  window.history.replaceState(null, "", url);
  if (session) writeStored("t2e.remote.lastConversation", url.search);
}

export function phoneError(error: unknown, fallback: string) {
  if (error instanceof RemoteRpcError && error.status === 400) {
    return errorMessage(error, fallback, /[가-힣]/u.test(error.message) ? "ko" : "en");
  }
  return errorMessage(error, fallback);
}
export function actionError(error: unknown) {
  const offline =
    error instanceof TypeError || (error instanceof Error && error.name === "AbortError");
  return offline
    ? "Mac의 응답을 받지 못했어요. 연결 상태를 확인해 주세요."
    : phoneError(error, "Mac에서 요청을 처리하지 못했어요.");
}
