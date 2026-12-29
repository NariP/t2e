import { useLayoutEffect, useState } from "react";
import { displayLanguage, errorMessage } from "./error-text";
import { normalizeRemoteOrganizations } from "./host-commands";
import { organizationName } from "./orgs";
import { loadPhonePack } from "./phone-pack";
import { currentText } from "./translation.ts";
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
  language?: "en" | "ko";
  pack?: Awaited<ReturnType<typeof loadPhonePack>>;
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
  if (!response.ok) {
    const t = currentText();
    throw new RemoteRpcError(
      t("Check this device's connection.", "이 기기의 연결을 확인해 주세요."),
      response.status,
    );
  }
  const row = await response.json();
  const pack = await loadPhonePack(row.pack, async () => {
    const reply = await remoteFetch("/api/command", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "screenPack" }),
    });
    return reply.ok ? reply.json() : null;
  });
  const organizations = normalizeRemoteOrganizations(row);
  const directory = organizations.map((id) => ({
    id,
    name: organizationName(id, currentText(), rows),
  }));
  return {
    directory,
    pack,
    name: row.name || directory.map((row) => row.name).join(", "),
    execute: row.writable === true,
    expires: row.expires,
    organizations,
    language: row.language === "en" || row.language === "ko" ? row.language : undefined,
  };
}

export function phoneError(error: unknown, fallback: string) {
  if (error instanceof RemoteRpcError && error.status === 400) {
    if (error.pack && error.message) return error.message;
    return errorMessage(error, fallback, error.language);
  }
  return errorMessage(error, fallback);
}
export function actionError(error: unknown) {
  const offline =
    error instanceof TypeError || (error instanceof Error && error.name === "AbortError");
  const t = currentText();
  return offline
    ? t(
        "No reply came from the Mac. Check the connection.",
        "Mac의 응답을 받지 못했어요. 연결 상태를 확인해 주세요.",
      )
    : phoneError(
        error,
        t("The Mac couldn't handle the request.", "Mac에서 요청을 처리하지 못했어요."),
      );
}
const refusedCode = {
  en: "That code is wrong or has expired. Make a new code on your Mac.",
  ko: "코드가 틀렸거나 만료됐어요. Mac에서 새 코드를 만들어 주세요.",
};
export function pairingError(error: unknown) {
  const isRefused = error instanceof RemoteRpcError && error.status === 401;
  return isRefused ? refusedCode[displayLanguage()] : actionError(error);
}
