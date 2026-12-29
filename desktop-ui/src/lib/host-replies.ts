import type { RemoteStatus } from "../components/remote-settings-policy";
import type { TierPresetList } from "../features/organizations/tier-presets";
import type { DevServer } from "./dev-server-reply";
import type { council, review } from "./host-collaboration";
import type { listRoutines } from "./host-routines";
import type { listSkills, readSkill } from "./host-skills";
import type { connectorResources, engineCapabilities } from "./host-tools";
import type { InboxState } from "./inbox-store";
import type {
  BotCard,
  BotLog,
  BotProposal,
  BotSuggestion,
  BrowserFormReply,
  CloudReleaseDetail,
  CloudReleaseQueue,
  CodeListing,
  CreativeEngine,
  CreativeJob,
  DashboardInventory,
  DashboardOverview,
  FileDiff,
  FileView,
  FilledFields,
  FormPreview,
  GitActionReview,
  GitChanges,
  InboxDispatch,
  InboxReplyDraft,
  LeadRoute,
  LinkedTodo,
  LoginAccount,
  MemoryResetPreview,
  MemoryResetResult,
  MemoryView,
  NativeCommandReplies,
  OpenBotChat,
  PageLink,
  PairingCode,
  PetStatus,
  SavedSuggestion,
  SubscriptionQuota,
  SuggestionDraft,
  VaultStatus,
  WorkflowAuto,
  WorkflowDefinition,
  WorkflowList,
  WorkflowRunView,
  WorkflowStarted,
  WorkflowStepRows,
} from "./ipc.generated";
import type { TierTable } from "./model-tiers";
import type { ProviderProfile } from "./provider-profile";
import type { Memory, Session, Workspace } from "./workspace";
import type { SyncResponse } from "./workspace-sync";

type RoutineView = Awaited<ReturnType<typeof listRoutines>>[number];

type VaultView = {
  store: VaultStatus & { encryptedItems: number };
  migrated: number;
  pending: { id: string; org: string; label: string }[];
};

type VaultAccountView = {
  id: string;
  org: string;
  service: string;
  label: string;
  scope: string;
  identity: string;
  kind: string;
  archived: boolean;
  needsReconnect: boolean;
  hasSecret: boolean;
};

type RustCommandsThroughHost = {
  artifact_preview: string | ArrayBuffer;
  bot_route: LeadRoute;
  browser_action: { notice?: string };
  browser_form_fill: FilledFields & { submitted?: boolean };
  browser_form_prepare: FormPreview;
  browser_form_profile: Extract<BrowserFormReply, Record<string, string | undefined>> | null;
  browser_login_accounts: {
    url: string;
    ticket: string;
    accounts: (LoginAccount & { identity: string; org: string })[];
  };
  browser_login_spaces: { selected: string; spaces: { id: string; label: string }[] };
  chat_routine: RoutineView;
  chat_routine_toggle: RoutineView;
  connect_project: { id: string };
  connector_resources: Awaited<ReturnType<typeof connectorResources>>;
  desktop_pet_set: { enabled: boolean };
  desktop_pet_state: Omit<PetStatus, "waiting"> & {
    waiting: (PetStatus["waiting"][number] & { sessionId: string })[];
  };
  engine_capabilities: Awaited<ReturnType<typeof engineCapabilities>>;
  mcp_preset_status: Record<string, string>;
  import_external_session: Session;
  inbox_state: InboxState;
  inbox_todo: LinkedTodo | null;
  inquiry_progress: {
    id: string;
    targetTitle: string;
    question: string;
    targetBusy: boolean;
    status: "answering" | "cancelled" | "pending";
  }[];
  list_routines: RoutineView[];
  list_skills: Awaited<ReturnType<typeof listSkills>>;
  read_skill: Awaited<ReturnType<typeof readSkill>>;
  local_vault_status: VaultView;
  local_vault_action: VaultView;
  login_mcp_preset: Record<string, string>;
  mobile_frame: ArrayBuffer;
  model_tiers: TierTable;
  tier_presets: TierPresetList;
  mutual_review: Awaited<ReturnType<typeof review>>;
  project_memories: Memory[];
  remote_code: PairingCode;
  provider_save: ProviderProfile[];
  remote_external_enable: unknown;
  remote_external_restore: unknown;
  remote_status: RemoteStatus;
  remote_tailscale: { connected: boolean };
  start_assistant: string;
  start_work: string;
  submit_followup: string;
  subscription_limits: SubscriptionQuota;
  list_peers: import("./bot-mentions").PeerMentionRow[];
  today_council: Awaited<ReturnType<typeof council>>;
  vault_accounts: VaultAccountView[];
  workspace_state: Workspace;
  workspace_sync: SyncResponse;
};

type BotReplies = {
  chat: OpenBotChat;
  run: Pick<OpenBotChat, "sessionId">;
  watchAlert: InboxDispatch;
  list: BotProposal[];
  get: BotCard;
  save: BotCard;
  activate: BotCard;
  dismiss: BotCard;
  pause: BotCard;
  memory: MemoryView;
  memoryReset: MemoryResetPreview | MemoryResetResult;
  log: BotLog;
};

type Suggestions = {
  list: BotSuggestion[];
  draft: SuggestionDraft;
  accept: SavedSuggestion;
  dismiss: SavedSuggestion;
};

type CodeReplies = {
  changes: GitChanges;
  files: CodeListing;
  file: FileView | FileDiff;
  reveal: null;
  open: null;
  page: PageLink;
};

type ActionReply<A, Map, Field extends PropertyKey = "operation"> = A extends Record<Field, infer K>
  ? K extends keyof Map
    ? Map[K]
    : unknown
  : unknown;

type WorkflowResponse<A> = A extends { request: infer Request }
  ? Request extends { action: "list" }
    ? WorkflowList
    : Request extends { action: "run" }
      ? WorkflowStarted
      : Request extends { action: "flow"; step: string }
        ? WorkflowStepRows
        : Request extends { action: "flow" }
          ? WorkflowDefinition
          : Request extends { runId: string }
            ? WorkflowRunView
            : Request extends { action: "auto" }
              ? WorkflowAuto
              : NativeCommandReplies["workflow_card"]
  : NativeCommandReplies["workflow_card"];

type TypedCommandReply<C extends string, A> = C extends "workflow_card"
  ? WorkflowResponse<A>
  : C extends "cloud_release_list"
    ? A extends { deploymentId: string }
      ? CloudReleaseDetail
      : CloudReleaseQueue
    : C extends "code_view"
      ? ActionReply<A, CodeReplies, "what">
      : C extends "inbox_action"
        ? A extends { request: { kind: "draftReply" } }
          ? InboxReplyDraft
          : NativeCommandReplies[C]
        : C extends "creative_action"
          ? A extends { request: { op: "status" } }
            ? CreativeJob[]
            : A extends { request: { op: "engines" } }
              ? CreativeEngine[]
              : NativeCommandReplies[C]
          : C extends "deployment_dashboard"
            ? A extends { accountId: string }
              ? DashboardInventory
              : DashboardOverview
            : C extends "bot_control"
              ? ActionReply<A, BotReplies>
              : C extends "bot_suggestions"
                ? ActionReply<A, Suggestions>
                : C extends "git_op"
                  ? { result: string } | GitActionReview
                  : C extends keyof RustCommandsThroughHost
                    ? RustCommandsThroughHost[C]
                    : C extends keyof NativeCommandReplies
                      ? NativeCommandReplies[C]
                      : unknown;

export type CommandReply<C extends string, A> = C extends "session_servers"
  ? A extends { action: "list" }
    ? DevServer[]
    : unknown
  : TypedCommandReply<C, A>;
