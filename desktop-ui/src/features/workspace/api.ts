import { invoke } from "@tauri-apps/api/core";
import { type ListReply, readOnce, readSummaries } from "./message-feed";

export type Project = { id: string; name: string; org: string; path: string };
export type Bot = {
  id: string;
  name: string;
  org: string;
  memory: string;
  motion?: boolean;
  runner?: "claude" | "codex" | "gemini" | null;
  ask?: string[];
  status?: string;
  line?: string;
  gated?: number;
};
export type Conversation = {
  id: string;
  title: string;
  provider?: "claude" | "codex" | "gemini";
  botId?: string | null;
  status?: string;
};
export type { Message } from "./message-feed";
type Request = { kind: string } & Record<string, unknown>;
const queryReader = () =>
  readOnce((key: string) => invoke("workspace_query", { request: JSON.parse(key) }));
let reads = queryReader();
const summaries = readSummaries((key: string, known) =>
  invoke<ListReply<Conversation | Bot | Project>>("workspace_query", {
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
