import { invoke } from "@tauri-apps/api/core";
import { type ListReply, readOnce, readSummaries } from "./message-feed";

export type { Bot, Project, ThreadListItem as Conversation } from "@/lib/ipc.generated";
import type { Bot, Project, ThreadListItem } from "@/lib/ipc.generated";
export type { Message } from "./message-feed";
type Request = { kind: string } & Record<string, unknown>;
const queryReader = () =>
  readOnce((key: string) => invoke("workspace_query", { request: JSON.parse(key) }));
let reads = queryReader();
const summaries = readSummaries((key: string, known) =>
  invoke<ListReply<ThreadListItem | Bot | Project>>("workspace_query", {
    request: JSON.parse(key),
    summary: true,
    known,
  }),
);
export const query = <T>(request: Request) =>
  (["threads", "bots", "projects"].includes(request.kind) ? summaries : reads)(
    JSON.stringify(request),
  ) as Promise<T>;
export async function mutate<T = undefined>(request: Request) {
  const result = await invoke<T>("workspace_mutate", { request });
  summaries.invalidate();
  reads = queryReader();
  return result;
}
export const projectFolder = <T = unknown>(request: Record<string, unknown>) =>
  invoke<T>("workspace_project_folder", { request });
export const pickFolder = () => invoke<string | null>("workspace_pick_folder");
