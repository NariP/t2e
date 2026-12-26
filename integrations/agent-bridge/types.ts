import type {ApprovalPresentation} from './approval-shape.ts';

export type ToolDeclaration = {
  name: string;
  description: string;
  mutating?: boolean;
  readOnlyActions?: string[];
  botChat?: boolean;
};

export type ApiProtocol = 'openai-compatible' | 'anthropic-api';
export interface ApiConfig {
  protocol: ApiProtocol;
  baseUrl: string;
  model: string;
  apiKey?: string;
  effort?: string;
  maxTokens?: number;
  systemHint?: string;
}
export interface ApiUsage { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number }

export interface SkillTag { name: string; insert: string }

export interface RunConfig {
  api?: ApiConfig;
  cwd?: string;
  prompt?: string;
  task?: string;
  context?: string;
  systemHint?: string;
  attachments?: Attachment[];
  skills?: SkillTag[];
  provider?: string;
  model?: string | null;
  effort?: string | null;
  resume?: string | null;
  permissionMode?: 'bypass' | 'guarded' | 'ask' | string;
  readOnly?: boolean;
  botChat?: boolean;
  botTask?: boolean;
  taskEnvelope?: { grants?: string[]; refs?: string[] };
  enableCodeMode?: boolean;
  strictMcp?: boolean;
  allowedSkills?: string[];
  allowedMcps?: string[];
  appTools?: boolean;
  overlay?: boolean;
  actions?: string[];
  tools?: ToolDeclaration[];
  agyPath?: string;
  scriptsPath?: string;
  sessionId?: string;
  runId?: string;
  devServerRoot?: string;
  org?: string;
  allOrganizations?: boolean;
  language?: string;
  claudePath?: string;
  codexPath?: string;
  packet?: unknown;
  codexStorageRoot?: string;
  runnerProfileId?: string;
  runnerProfileDir?: string;
  runnerProfileDirs?: Partial<Record<'claude' | 'codex' | 'gemini', string>>;
  allowActions?: string[];
  workDirs?: string[];
  catalog?: boolean;
  limits?: boolean;
  capabilities?: boolean;
  contextRevision?: unknown;
  contextUpdate?: string;
  foundFiles?: { name: string; path: string; kind: string }[];
  untrustedContext?: { appName: string; bundleId: string; windowTitle: string; windowId: string | null; pid: number; windows?: { appName: string; bundleId: string; windowTitle: string }[] };
  conversationHistory?: unknown;
  givenHelp?: Record<string, string>;
}

export interface BridgeEvent {
  type: string;
  [key: string]: unknown;
}
export interface SubagentEvent extends BridgeEvent {
  type: 'subagent_started' | 'subagent_progress' | 'subagent_finished' | 'subagent_cancelled';
  parentRunId: string;
  subagentId: string;
  role: string;
  status: 'running' | 'completed' | 'failed' | 'cancelled';
}
export type Emit = (event: BridgeEvent) => void;
export type Finish = (status: 'completed' | 'failed' | 'stopped', error?: string, reason?: 'execution_interrupted') => void;

export interface OutcomeCounts {
  found: number;
  included: number;
  excluded: number;
  excludedReason?: string;
}

export interface OutcomeLesson {
  key: string;
  method: string;
  outcome?: 'completed' | 'failed' | 'fallback';
  summary: string;
}

export interface OutcomeItem {
  label: string;
  detail: string;
}

export interface TaskOutcome {
  status: 'completed' | 'partial' | 'incomplete' | 'needs_input';
  summary: string;
  answer?: string;
  lead?: string;
  items?: OutcomeItem[];
  plan?: string;
  evidence: string[];
  remaining: string[];
  evidenceKind?: 'direct' | 'inferred';
  basis?: string;
  caveats?: string[];
  counts?: OutcomeCounts;
  lesson?: OutcomeLesson;
  source?: 'agent_report';
}
export interface Attachment {
  name: string;
  path: string;
  mime: string;
}
export interface LimitWindow {
  usedPercent: number;
  windowDurationMins: number;
  resetsAt: number | null;
}
export interface LimitBucket {
  limitName: string;
  primary: LimitWindow | null;
  secondary?: LimitWindow | null;
}

export interface AskReply {
  allow: boolean;
  answers?: Record<string, string>;
  scope?: 'run';
  refusal?: {error: string; code: 'plan_required'; useInstead: 'approval_plan'};
}
export type Ask = (kind: 'permission' | 'question', title: string, details?: string | ApprovalPresentation, questions?: unknown[], id?: string, signal?: AbortSignal) => Promise<AskReply>;

export type AppRequest = (action: string, input: unknown, timeoutMs?: number) => Promise<unknown>;

export interface HistoryMessage {
  id: string;
  role: string;
  text: string;
  attachments: unknown[];
}

export interface ToolEvent {
  tool_name: string;
  tool_input?: {command?: unknown; deviceId?: unknown; actions?: Array<{name: string}>} | null;
  tool_response?: {isError?: unknown; error?: unknown} | null;
}
