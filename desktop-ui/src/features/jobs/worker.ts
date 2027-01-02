import { publishOnSuccess, signals } from "@/lib/signals";
import { readStored, writeStored } from "@/lib/stored";
import { type Text, currentText } from "@/lib/translation";
import { nativeWorkspace, remoteWorkspace } from "@/lib/workspace";
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";

export type Operation = "record" | "browserSite" | "githubAccount";
export type DiscoveredHost = { alias: string; label?: string };
export type Location = {
  connectorId?: string | null;
  accountId?: string | null;
  id: string;
  name: string;
  capabilities: { journal: boolean; browser: boolean; github: boolean };
};
export type WorkerState = {
  results: { source: string; id: string; at: number; ok: boolean; value: string }[];
  jobs: { id: string; due: number; interval: number }[];
  addons?: { id: string; enabled: boolean; revision: number; topic: string }[];
};
export const MAC = "mac";
export const placeName = (location: Location, t: Text = currentText()) =>
  location.id === MAC
    ? t("This Mac", "이 Mac")
    : t("Cloud server · {name}", "클라우드 서버 · {name}", { name: location.name });
const capability = { record: "journal", browserSite: "browser", githubAccount: "github" } as const;

export function locationOptions(locations: Location[], operation: Operation) {
  return locations.filter(
    (location) =>
      location.capabilities[capability[operation]] &&
      (operation !== "browserSite" || location.id === MAC),
  );
}

export const servers = (locations: Location[]) => locations.filter((row) => row.id !== MAC);

export function operationInput(operation: Operation, text: string) {
  if (operation === "record") return { kind: "record", text };
  if (operation === "browserSite") return { kind: "browserSite", profile: text };
  return { kind: "githubAccount" };
}

export async function requestToken(payload: unknown) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify(payload)),
  );
  const hash = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
  const key = `t2e.pending.worker.${hash}`;
  const id = readStored(key) ?? crypto.randomUUID();
  writeStored(key, id);
  return {
    id,
    accepted() {
      if (readStored(key) === id) writeStored(key, null);
    },
  };
}

export function worker<T>(request: Record<string, unknown>) {
  const args = { action: { kind: "worker", request } };
  const result = invoke<T>("jobs_control", args);
  if (request.kind === "discoverHosts") return result;
  return publishOnSuccess("jobs_control", args, result);
}

export const workerLocations = (organization: string) =>
  worker<Location[]>({ kind: "locations", organization });

export const workerRun = <T>(
  organization: string,
  location: string,
  input: Record<string, unknown>,
) => worker<T>({ kind: "run", organization, location, input: { ...input, organization } });

const cache = new Map<string, { at: number; value: Promise<unknown> }>();
const fresh = 10_000;
function cached<T>(key: string, load: () => Promise<T>) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < fresh) return hit.value as Promise<T>;
  const value = load();
  cache.set(key, { at: Date.now(), value });
  value.catch(() => cache.delete(key));
  return value;
}

signals.workersChange.on(() => cache.clear());

export function refreshWorkerLocations() {
  cache.clear();
  signals.workersChange.send();
}

const available = nativeWorkspace && !remoteWorkspace;

function useWorker<T>(
  kind: string,
  args: string[] | null,
  load: (args: string[]) => Promise<T>,
  empty: T,
) {
  const key = args && JSON.stringify([kind, ...args]);
  const [value, setValue] = useState<{ key: string | null; value?: T }>({ key: null });
  const [round, setRound] = useState(0);
  signals.workersChange.useOn(() => setRound((n) => n + 1));
  useEffect(() => {
    if (!key || !available || round < 0) return;
    let live = true;
    const parts: string[] = JSON.parse(key).slice(1);
    cached(key, () => load(parts)).then(
      (next) => {
        if (live) setValue({ key, value: next });
      },
      () => {
        if (live) setValue({ key });
      },
    );
    return () => {
      live = false;
    };
  }, [key, round, load]);
  return value.key === key && value.value !== undefined ? value.value : empty;
}

const none: Location[] = [];
const loadLocations = ([organization = ""]: string[]) => workerLocations(organization);
export const useWorkerLocations = (organization: string | undefined) =>
  useWorker("locations", organization ? [organization] : null, loadLocations, none);

const noHosts: DiscoveredHost[] = [];
async function loadHosts([organization = ""]: string[]) {
  const result = await worker<{ hosts: DiscoveredHost[] }>({ kind: "discoverHosts", organization });
  return Array.isArray(result?.hosts) ? result.hosts : noHosts;
}
export const useDiscoveredHosts = (organization: string | undefined) =>
  useWorker("discoverHosts", organization ? [organization] : null, loadHosts, noHosts);
