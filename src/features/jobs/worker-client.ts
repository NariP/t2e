import { invoke } from "@tauri-apps/api/core";
import { type Location, type Operation, requestToken } from "./worker-policy";
export const worker = <T>(request: Record<string, unknown>) =>
  invoke<T>("jobs_control", { action: { kind: "worker", request } });
export const workerLocations = (organization: string) =>
  worker<Location[]>({ kind: "locations", organization });
export const workerRun = <T>(
  organization: string,
  location: string,
  input: Record<string, unknown>,
) => worker<T>({ kind: "run", organization, location, input: { ...input, organization } });
export interface ChatTask {
  operation: Operation | "chat";
  location: string;
  name: string;
}
export const defaultTask: ChatTask = { operation: "chat", location: "mac", name: "This Mac" };
export async function submitChatTask(org: string, thread: string, task: ChatTask, text: string) {
  const operation =
    task.operation === "record"
      ? { kind: "record", text }
      : task.operation === "browserSite"
        ? { kind: "browserSite", profile: text }
        : { kind: "githubAccount" };
  const token = await requestToken(localStorage, ["chat", org, thread, task.location, operation]);
  await worker({
    kind: "chat",
    organization: org,
    thread,
    location: task.location,
    id: token.id,
    operation,
  });
  return token;
}
