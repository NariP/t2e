import { readStored, writeStored } from "@/lib/stored";
import { invoke } from "@tauri-apps/api/core";

export type Operation = "record" | "browserSite" | "githubAccount";
export type Location = {
  id: string;
  name: string;
  capabilities: { journal: boolean; browser: boolean; github: boolean };
};
export type TaskChoice = { operation: Operation | "chat"; location: string; name: string };
export const MAC = "mac";
export const MAC_NAME = "이 Mac";
export const chatTask: TaskChoice = { operation: "chat", location: MAC, name: MAC_NAME };
export const placeName = (location: Location) => (location.id === MAC ? MAC_NAME : location.name);
const capability = { record: "journal", browserSite: "browser", githubAccount: "github" } as const;

export function locationOptions(locations: Location[], operation: Operation) {
  return locations.filter(
    (location) =>
      location.capabilities[capability[operation]] &&
      (operation !== "browserSite" || location.id === MAC),
  );
}

export function afterSubmit(location: string, when: "once" | "routine" | "addon") {
  return when === "once" ? MAC : location;
}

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

export const worker = <T>(request: Record<string, unknown>) =>
  invoke<T>("jobs_control", { action: { kind: "worker", request } });

export const workerLocations = (organization: string) =>
  worker<Location[]>({ kind: "locations", organization });

export const workerRun = <T>(
  organization: string,
  location: string,
  input: Record<string, unknown>,
) => worker<T>({ kind: "run", organization, location, input: { ...input, organization } });

export async function submitConversationTask(
  organization: string,
  thread: string,
  task: TaskChoice & { operation: Operation },
  text: string,
) {
  const operation = operationInput(task.operation, text);
  const token = await requestToken(["chat", organization, thread, task.location, operation]);
  await worker({
    kind: "chat",
    organization,
    thread,
    location: task.location,
    id: token.id,
    operation,
  });
  token.accepted();
  return token.id;
}
