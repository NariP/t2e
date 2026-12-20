import { invoke } from "@tauri-apps/api/core";
import type {
  Activity,
  Bot,
  BotTask,
  Conditional,
  Followup,
  JournalEntry,
  LatestReview,
  LeadRoute,
  MessageFeed,
  PendingDecision,
  Project,
  RecentDecision,
  Relation,
  RelayReceipt,
  RelayTarget,
  RendererIndex,
  StoredMessage,
  Thread,
  ThreadListItem,
  WorkspaceMemory,
} from "./ipc.generated";

type Read = {
  latestReview: LatestReview | null;
  pendingDecisions: PendingDecision[];
  recentDecisions: RecentDecision[];
  relayTargets: RelayTarget[];
  relayReceipts: RelayReceipt[];
  messageFeed: MessageFeed;
  followups: Followup[];
  relations: Relation[];
  entries: JournalEntry[];
  memories: WorkspaceMemory[];
  projects: Project[];
  rendererIndex: RendererIndex;
  importedProjects: Project[];
  bots: Bot[];
  botTasks: BotTask[];
  threads: ThreadListItem[];
  thread: Thread;
  leadRoute: LeadRoute;
  messages: StoredMessage[];
  activities: Activity[];
};

type SummaryKind = "rendererIndex" | "projects" | "bots" | "threads";

export function queryWorkspace<K extends keyof Read>(
  request: { kind: K } & Record<string, unknown>,
) {
  return invoke<Read[K]>("workspace_query", { request });
}

export function queryWorkspaceSummary<K extends SummaryKind>(
  request: { kind: K } & Record<string, unknown>,
  known?: string,
) {
  return invoke<Conditional<Read[K]>>("workspace_query", { request, summary: true, known });
}
