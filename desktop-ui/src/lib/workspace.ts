import type { Provider } from "@/lib/providers";
import { isTauri } from "@tauri-apps/api/core";
import type { ApprovalPresentation } from "../../../integrations/agent-bridge/approval-shape";
import type { BotRow, Suggestion } from "./bots";
import type { Operation } from "./connector-actions";
import type { Language } from "./error-text";
import { useHide, withoutHiddenOrgs } from "./hide-mode";
import { hostCommand } from "./host-commands";
import type { CommandReply } from "./host-replies";
import type {
  EnginesStatus,
  Project as NativeProject,
  RecentDecision,
  RunnerModel,
} from "./ipc.generated";
import { mark } from "./jank-probe";
import { publishOnSuccess } from "./signals";
import { createStablePoll } from "./stable-poll.ts";
import { currentText, textError } from "./translation.ts";
export const remoteWorkspace = location.pathname === "/remote" || location.pathname === "/remote/";
export const nativeWorkspace = isTauri() || remoteWorkspace;
export type Project = NativeProject & { assistant?: boolean };
export type Memory = {
  id: string;
  projectId: string;
  title: string;
  content: string;
  kind: "note" | "run" | "decision" | "observation";
  sourceSession: string | null;
  updatedAt: string;
};
export type ApprovalPurpose = "createProject";
export type Approval = {
  presentation?: ApprovalPresentation;
  repository?: string;
  org?: string;
  code?: {
    address: string;
    frames?: string[];
    length?: number | null;
    expiresAt: number;
    closed?: boolean;
    kind?: "secret" | "code";
    fields?: { name: string; label: string; length?: number | null }[];
  };
  id: string;
  kind: string;
  title: string;
  details: string;
  operation?: Operation;
  purpose?: ApprovalPurpose;
  questions?: {
    id?: string;
    question: string;
    header?: string;
    options?: { label: string; description?: string }[];
  }[];
};
export type DecisionRecord = RecentDecision;
export type ModelChoice = RunnerModel;
export type Session = {
  featureId?: string | null;
  featureBranch?: string | null;
  waitingForFeature?: { title: string; branch: string; awaitingApproval: boolean } | null;
  leftover?: { kind: string; count: number; items: string[] } | null;
  settled?: { kind: string; byBot: boolean; note: string } | null;
  planId?: string | null;
  planTitle?: string | null;
  summaryOnly?: boolean;
  loginCodeStatus?: string;
  reporting?: boolean;
  runId?: string;
  runModel?: string | null;
  followUps?: {
    message: Session["messages"][number];
    immediate: boolean;
    state: string;
    error?: string | null;
  }[];
  permissionMode?: PermissionMode;
  botId?: string;
  kind?: "" | "bot-chat" | "bot-task";
  archived: boolean;
  reviewOnly: boolean;
  interrupted?: boolean;
  model: string | null;
  effort: string | null;
  settingsHistory: {
    event?: string;
    outcome?: {
      status: string;
      summary?: string;
      answer?: string;
      evidence?: string[];
      remaining?: string[];
      evidenceKind?: string;
      basis?: string;
      caveats?: string[];
      counts?: {
        found: number;
        included: number;
        excluded: number;
        excludedReason?: string;
      };
      source?: string;
    };
    messageCount?: number;
    from?: Provider;
    to?: Provider;
    injectedChars?: number;
    at: string;
    model: string;
    effort: string;
    runId: string;
  }[];
  id: string;
  projectId: string;
  provider: Provider;
  title: string;
  remoteId: string | null;
  status: string;
  messages: {
    author?: string;
    internal?: boolean;
    notices?: string[];
    reports?: {
      title: string;
      body: string;
      child: string;
      status?: string;
      branch?: string | null;
    }[];
    id: string;
    role: string;
    text: string;
    request?: string | null;
    run?: string | null;
    model?: string | null;
    attachments?: { id: string; name: string; mime: string; size: number }[];
  }[];
  activities: { text: string; detail: string }[];
  approvals: Approval[];
  decisions?: DecisionRecord[];
  error: string | null;
  updatedAt: string;
  context: string;
  usage: unknown;
};
export type Workspace = {
  projects: Project[];
  sessions: Session[];
  memoryRevision?: number;
  bots?: BotRow[];
  suggestions?: Suggestion[];
  botsRevision?: number;
};
export type PermissionMode = "bypass" | "guarded" | "ask";
export type Engines = EnginesStatus;
export class RemoteRpcError extends Error {
  readonly status: number;
  readonly language?: Language;
  readonly pack: boolean;
  constructor(message: string, status: number, language?: Language, pack = false) {
    super(message);
    this.pack = pack;
    this.status = status;
    this.language = language;
  }
}
export function remoteFetch(url: string, init: RequestInit, timeoutMs = 20000): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  return fetch(url, { ...init, signal: controller.signal }).finally(() => clearTimeout(timer));
}
function remoteFailure() {
  const t = currentText();
  return t("Remote access error.", "원격 연결 오류");
}
export function remoteCall<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  return remoteFetch("/api/rpc", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ command, args: args || {} }),
  }).then(async (response) => {
    const body = await response.json();
    if (!response.ok) {
      const language = body.language === "en" || body.language === "ko" ? body.language : undefined;
      throw new RemoteRpcError(
        body.error || remoteFailure(),
        response.status,
        language,
        !!body.pack,
      );
    }
    return body.result as T;
  });
}
export function call<
  C extends string,
  const A extends Record<string, unknown> | undefined = undefined,
>(command: C, args?: A): Promise<CommandReply<C, A>> {
  if (remoteWorkspace)
    return publishOnSuccess(command, args, remoteCall<CommandReply<C, A>>(command, args));
  if (!nativeWorkspace)
    return Promise.reject(
      textError((t) =>
        t(
          "Connect and run projects in the installed T2E Mac app.",
          "프로젝트 연결과 실행은 설치한 T2E Mac 앱에서 이용해 주세요.",
        ),
      ),
    );
  const started = performance.now();
  const pending = (hostCommand(command, args) as Promise<CommandReply<C, A>>)
    .then((result) =>
      command === "workspace_sync" ? result : withoutHiddenOrgs(result, useHide.getState()),
    )
    .finally(() => mark(`call:${command}`, performance.now() - started));
  return publishOnSuccess(command, args, pending);
}

const pollOnce = createStablePoll(call);
export function poll<
  C extends string,
  const A extends Record<string, unknown> | undefined = undefined,
>(command: C, args?: A): Promise<CommandReply<C, A>> {
  return pollOnce(command, args) as Promise<CommandReply<C, A>>;
}
