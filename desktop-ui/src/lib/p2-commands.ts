import { invoke, isTauri } from "@tauri-apps/api/core";
import { isMissingCommand } from "./error-text";
import { textError } from "./translation.ts";

export type ProviderKind =
  | "open_ai_compatible"
  | "anthropic_api"
  | "local_ollama"
  | "local_lm_studio";
export type ProviderRegistration = {
  id: string;
  label: string;
  kind: ProviderKind;
  baseUrl: string;
  defaultModel: string;
  capabilities: {
    supportsTools: boolean;
    supportsVision: boolean;
    supportsCodeMode: boolean;
    isLocal: boolean;
  };
};
type Timestamps = { createdAt: number; updatedAt: number };
export type RegisteredProvider = ProviderRegistration & Timestamps;
export type ProfileRegistration = {
  id: string;
  providerId: string;
  label: string;
  vaultKeyAlias: string;
  orgId: string | null;
};
export type ProviderProfile = ProfileRegistration & Timestamps & { isActive: boolean };
type ProfileSwitch = {
  providerId: string;
  activeProfileId: string;
  runningSessionsUnaffected: number;
};
type CapabilityRequest = { tools?: boolean; vision?: boolean; codeMode?: boolean };
export type BuildLock = {
  owner_thread: string;
  command: string;
  acquired_at: number | null;
  queued_waiters: number;
};
export type Candidate = {
  id: string;
  org_scope: string;
  target: "skill" | "notice";
  samples: number;
  successes: number;
};
type Observation = { messageId: number; correction?: boolean; target?: "skill" | "soul" };
type Verification = {
  id: number;
  beforeSamples: number;
  afterSamples: number;
  beforeSuccesses?: number;
  afterSuccesses?: number;
  beforeCorrections?: number;
  afterCorrections?: number;
};
type Metrics = {
  before_samples: number;
  after_samples: number;
  before_rate: number;
  after_rate: number;
  before_successes: number;
  after_successes: number;
  before_correction_rate: number;
  after_correction_rate: number;
  rollback_recommended: boolean;
};
export type Proposal = {
  id: number;
  target: "skill" | "soul";
  patch: string;
  reason: string;
  org_scope: string;
  space: string;
  message_ids: number[];
  verification: Metrics | null;
  state: "proposed" | "verified" | "applied" | "rolled_back" | "dismissed";
  space_name?: string;
  applied_runner?: string;
  applied_skill?: string;
  applied_at?: number;
};
export type Board = {
  id: string;
  orgId: string;
  repoRoot: string;
  title: string;
  createdAt: number;
};
export type Task = {
  id: string;
  boardId: string;
  title: string;
  status: "open" | "claimed" | "done";
  claimedBy: string | null;
  leaseUntil: number | null;
  summary: string | null;
  artifacts: string[];
  updatedAt: number;
};
export type BoardMessage = {
  id: string;
  boardId: string;
  author: string;
  body: string;
  mentions: string[];
  artifactPaths: string[];
  createdAt: number;
};
export type BoardRef = { thread: string; boardId: string };
export type BoardMember = {
  boardId: string;
  handle: string;
  threadId: string | null;
  role: string;
  botId: string | null;
  depth: number;
  state: string;
  worktreeBranch: string | null;
};
export type BoardTeamStatus = {
  board: Board;
  state: string;
  projectId: string;
  leadThread: string;
  leadBot: string | null;
  stagingBranch: string | null;
  maxConcurrent: number;
  maxDepth: number;
  summary: string | null;
  members: BoardMember[];
  quotas: {
    maxOutbound: number;
    maxInFlightPerTarget: number;
    myOutbound: number;
  };
};
type TaskRef = BoardRef & { taskId: string };
export type BatchStep = { id: string; tool: string; args: unknown };
type Preflight = {
  allowed: boolean;
  blockedStepId: string | null;
  steps: {
    id: string;
    tool: string;
    safetyClass: "read_only" | "write" | "external_send" | "approval_required" | "wait";
  }[];
};

export function validVaultAlias(value: string) {
  return /^[a-zA-Z0-9_.-]{1,64}$/.test(value) && !/^(sk[-_]|AIza|ghp_|xoxb-)/i.test(value);
}

export function p2Available() {
  return typeof window !== "undefined" && isTauri() && "__TAURI_INTERNALS__" in window;
}

async function request<T>(
  command: string,
  args: Record<string, unknown> = {},
): Promise<T | undefined> {
  if (!p2Available()) return undefined;
  return invoke<T>(command, args).catch((error: unknown) => {
    if (isMissingCommand(error, command)) return undefined;
    throw error;
  });
}

export function requireP2<T>(result: T | undefined): T {
  if (result === undefined)
    throw textError((t) =>
      t(
        "Try again in a desktop app that supports this feature.",
        "이 기능을 지원하는 데스크톱 앱에서 다시 시도해 주세요.",
      ),
    );
  return result;
}

export const p2 = {
  customProvidersList: () => request<RegisteredProvider[]>("custom_providers_list"),
  customProviderRegister: (provider: ProviderRegistration) =>
    request<RegisteredProvider>("custom_provider_register", { provider }),
  customProviderDelete: (providerId: string) =>
    request<null>("custom_provider_delete", { providerId }),
  customProviderProfilesList: (providerId: string, orgId: string | null = null) =>
    request<ProviderProfile[]>("custom_provider_profiles_list", { providerId, orgId }),
  customProviderProfileAdd: (profile: ProfileRegistration) =>
    request<ProviderProfile>("custom_provider_profile_add", { profile }),
  customProviderProfileSwitch: (
    providerId: string,
    profileId: string,
    orgId: string | null = null,
  ) => request<ProfileSwitch>("custom_provider_profile_switch", { providerId, profileId, orgId }),
  customProviderProfileDelete: (
    providerId: string,
    profileId: string,
    orgId: string | null = null,
  ) => request<null>("custom_provider_profile_delete", { providerId, profileId, orgId }),
  customProviderCheckCapabilities: (providerId: string, requestFlags: CapabilityRequest) =>
    request<string[]>("custom_provider_check_capabilities", { providerId, request: requestFlags }),
  workspaceBuildLockStatus: (thread: string) =>
    request<BuildLock | null>("workspace_build_lock_status", { thread }),
  skillImprovementScoreCandidates: (thread: string, candidates: Candidate[]) =>
    request<{ candidates: (Candidate & { score: number })[] }>(
      "skill_improvement_score_candidates",
      { thread, candidates },
    ),
  skillImprovementObserve: (thread: string, observation: Observation) =>
    request<{ samples: number; proposal: Proposal | null }>("skill_improvement_observe", {
      thread,
      observation,
    }),
  skillImprovementListOrg: (organization: string) =>
    request<{ proposals: Proposal[] }>("skill_improvement_list_org", { organization }),
  skillImprovementDecide: (organization: string, id: number, decision: "rollback" | "dismiss") =>
    request<Proposal>("skill_improvement_decide", { organization, id, decision }),
  skillImprovementProposals: (thread: string) =>
    request<{ proposals: Proposal[] }>("skill_improvement_proposals", { thread }),
  skillImprovementVerify: (thread: string, record: Verification) =>
    request<Metrics>("skill_improvement_verify", { thread, record }),
  swarmBoardCreate: (args: BoardRef & { title: string; projectId?: string }) =>
    request<Board>("swarm_board_create", args),
  swarmBoardCreateTask: (args: TaskRef & { title: string }) =>
    request<Task>("swarm_board_create_task", args),
  swarmBoardClaimTask: (args: TaskRef & { leaseSeconds: number }) =>
    request<Task>("swarm_board_claim_task", args),
  swarmBoardCompleteTask: (args: TaskRef & { summary: string; artifacts?: string[] }) =>
    request<Task>("swarm_board_complete_task", args),
  swarmBoardPostMessage: (
    args: BoardRef & {
      messageId: string;
      body: string;
      mentions?: string[];
      artifactPaths?: string[];
    },
  ) => request<BoardMessage>("swarm_board_post_message", args),
  swarmBoardUnreadMentions: (args: BoardRef) =>
    request<BoardMessage[]>("swarm_board_unread_mentions", args),
  swarmBoardAckMentions: (args: BoardRef & { mentionHandle: string; messageIds: string[] }) =>
    request<number>("swarm_board_ack_mentions", args),
  swarmBoardStatus: (args: BoardRef & { projectId?: string }) =>
    request<BoardTeamStatus>("swarm_board_status", args),
  codemodeBatchPreflight: (steps: BatchStep[]) =>
    request<Preflight>("codemode_batch_preflight", { steps }),
};
