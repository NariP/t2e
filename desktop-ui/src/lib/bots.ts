import type { BotAvatarSpec, BotMood } from "@/components/bot-avatar";
import type { Plan } from "@/lib/plan-view";
import type { Provider } from "@/lib/providers";
import { useSyncExternalStore } from "react";
import { useStoreWithEqualityFn } from "zustand/traditional";
import { type StoreApi, createStore } from "zustand/vanilla";
import { optionalSync } from "./error-text.ts";
import { useHide, visibleWorkspace } from "./hide-mode";
import { lastReplyLine } from "./reply-line";
import { signals } from "./signals";
import { readStoredJson, writeStoredJson } from "./stored";
import { type Project, type Session, type Workspace, remoteWorkspace } from "./workspace";
import { workspaceStore } from "./workspace-store";

export type BotAskKind = "publish" | "merge" | "send" | "delete-outside";
export const BOT_ASK_OPTIONS: { id: BotAskKind; label: string; hint: string }[] = [
  {
    id: "publish",
    label: "배포·게시",
    hint: "문서·패키지·설정 등을 외부에 올릴 때 다시 묻지 않아요.",
  },
  {
    id: "merge",
    label: "브랜치 병합",
    hint: "작업을 마친 코드를 기본 브랜치에 합칠 때 다시 묻지 않아요.",
  },
  {
    id: "send",
    label: "외부 전송·답장",
    hint: "정해진 봇 흐름 안의 외부 전송·답장을 다시 묻지 않아요. (커넥터 쓰기는 별도 확인)",
  },
  {
    id: "delete-outside",
    label: "작업 폴더 밖 삭제",
    hint: "프로젝트 폴더 바깥 파일을 지울 때 다시 묻지 않아요.",
  },
];
export type BotScope =
  | { kind: "all" }
  | { kind: "orgs"; orgs: string[] }
  | { kind: "projects"; ids: string[] };
export type ReviewVerdict = {
  verdict: "pass" | "fix";
  summary?: string;
  issues: { text: string; where?: string }[];
};
export type BotTaskInfo = {
  projectId: string;
  requestId: string;
  createdAt: string;
  origin: string;
  reported?: boolean | string;
  reportedAt?: string;
  tier?: "design" | "review" | "build";
  parent?: string;
  gate?: {
    state: "reviewing" | "fixing" | "passed" | "decide" | "skipped" | "unclear";
    round: number;
    review?: string;
    verdict?: ReviewVerdict;
  };
};
export type BotAutonomy = "quiet" | "suggest" | "auto";
export type BotWatch = {
  sources: string[];
  from?: string;
  subject?: string;
  importantOnly?: boolean;
};
export type FlowStep = {
  id: string;
  title: string;
  projectId: string;
  prompt: string;
  kind: "docs" | "ui" | "logic" | "other" | "user";
  after: string[];
  status: "pending" | "running" | "waiting" | "todo" | "done" | "failed";
  sessionId?: string | null;
  attempt?: number;
  error?: string;
};
export type FlowDecision = {
  id: string;
  question: string;
  options: string[];
  recommended: number;
  reversible: boolean;
  before: string[];
  answer?: number | null;
  by?: "user" | "default" | null;
};
export type FlowWaiting = {
  kind: "approve" | "decide" | "todo" | "failed" | "approval";
  text: string;
  decisionId?: string;
  stepId?: string;
  blocking?: boolean;
} | null;
export type FlowRow = {
  id: string;
  botId: string;
  title: string;
  goal: string;
  status: "draft" | "running" | "done" | "cancelled";
  steps: FlowStep[];
  decisions: FlowDecision[];
  actions: string[];
  templateId?: string | null;
  updatedAt?: string;
  revision?: number;
  waiting: FlowWaiting;
  progress: [number, number];
};
export type FlowTemplate = {
  id: string;
  name: string;
  title: string;
  auto: boolean;
  steps: number;
  decisions: number;
};
export type BotRow = {
  next?: {
    id: string;
    phase: string;
    text: string;
    recommendation: string;
    risk: string;
    design: boolean;
    project: string;
  }[];
  id: string;
  flows?: FlowRow[];
  flowTemplates?: FlowTemplate[];
  key: string;
  name: string;
  org?: string;
  watch?: BotWatch;
  watchSeen?: string[];
  watchAfter?: Record<string, number>;
  watchSince?: string;
  order?: number;
  plans?: Plan[];
  responsibility: string;
  reason: string;
  provider: Provider;
  skills: string[];
  memory: string;
  revision: number;
  status: "proposed" | "active" | "paused" | "dismissed";
  projectId: string;
  scope: BotScope;
  ask?: BotAskKind[];
  sessionIds: string[];
  taskInfo: Record<string, BotTaskInfo>;
  chatSessionId?: string;
  chatHistory: string[];
  avatar?: BotAvatarSpec;
  createdAt?: string;
  dailyReport: { enabled: boolean; time: string; lastDate?: string };
  autonomy: BotAutonomy;
  chain: number;
};
export type Suggestion = {
  id: string;
  kind: "skill" | "script" | "routine" | "bot" | "assign" | "bot-change" | "flow";
  title: string;
  summary: string;
  evidence: { sessionId: string; messageId?: string; at: string; excerpt?: string }[];
  botId?: string;
  projectIds?: string[];
  createdAt: string;
  status: string;
  field?: string;
  value?: unknown;
};
export const AUTONOMY: { id: BotAutonomy; label: string; hint: string }[] = [
  { id: "quiet", label: "조용히", hint: "결과를 기록만 하고 먼저 말 걸지 않아요." },
  { id: "suggest", label: "제안", hint: "다음 할 일을 버튼으로 제안하고, 고르면 진행해요." },
  {
    id: "auto",
    label: "알아서",
    hint: "범위 안에서 다음 일을 직접 맡겨요. 세 번 이어지면 멈추고 물어봐요.",
  },
];

const emptyWorkspace: Workspace = { projects: [], sessions: [] };
const remoteStore = createStore<{ data: Workspace }>(() => ({ data: emptyWorkspace }));
export function publishRemoteWorkspace(data: Workspace) {
  if (data !== remoteStore.getState().data) remoteStore.setState({ data }, true);
}
const store: Pick<
  StoreApi<{ data: Workspace }>,
  "getState" | "getInitialState" | "subscribe"
> = remoteWorkspace ? remoteStore : workspaceStore;
const read = () => visibleWorkspace(store.getState().data, useHide.getState());
const noBots: BotRow[] = [];
const noSuggestions: Suggestion[] = [];
function useView<T>(select: (data: Workspace) => T, same: (a: T, b: T) => boolean = Object.is) {
  const hide = useHide();
  return useStoreWithEqualityFn(store, (state) => select(visibleWorkspace(state.data, hide)), same);
}
export function useBotWorkspace() {
  return useView((data) => data);
}
export function useWorkspacePart<T>(select: (data: Workspace) => T) {
  return useView(select);
}
export const sameList = <T>(a: readonly T[], b: readonly T[]) =>
  a.length === b.length && a.every((v, i) => v === b[i]);
export function useWorkspaceSelect<T>(
  select: (data: Workspace) => T,
  same: (a: T, b: T) => boolean,
) {
  return useView(select, same);
}
export function sameRow<T extends object>(a: T, b: T): boolean {
  if (a === b) return true;
  const keys = Object.keys(a) as (keyof T)[];
  return keys.length === Object.keys(b).length && keys.every((k) => Object.is(a[k], b[k]));
}
export function sameRows<T extends object>(a: readonly T[], b: readonly T[]): boolean {
  return (
    a === b ||
    (a.length === b.length &&
      a.every((row, i) => {
        const other = b[i];
        return other !== undefined && sameRow(row, other);
      }))
  );
}
export function perWorkspace<T>(compute: (data: Workspace) => T): (data: Workspace) => T {
  const done = new WeakMap<Workspace, { value: T }>();
  return (data) => {
    let hit = done.get(data);
    if (!hit) {
      hit = { value: compute(data) };
      done.set(data, hit);
    }
    return hit.value;
  };
}
export function useSession(id: string | undefined) {
  return useView((data) => (id ? sessionIndex(data.sessions).get(id) : undefined));
}
const noSessions: Session[] = [];
const botsSessions = perWorkspace((data) => {
  if (!data.bots?.length) return noSessions;
  const ids = new Set<string>();
  for (const bot of data.bots) {
    for (const id of bot.sessionIds || []) ids.add(id);
    if (bot.chatSessionId) ids.add(bot.chatSessionId);
  }
  return data.sessions.filter((s) => ids.has(s.id));
});
export function useBotsSessions() {
  return useWorkspaceSelect(botsSessions, sameList);
}
export function useSessionsById(ids: string[]) {
  return useWorkspaceSelect((data) => {
    const index = sessionIndex(data.sessions);
    return ids.map((id) => index.get(id)).filter((s): s is Session => !!s);
  }, sameList);
}
export type BotView = { loaded: boolean; bot?: BotRow; sessions: Session[] };
function botView(data: Workspace, bot: BotRow | undefined, also?: string): BotView {
  if (!bot) return { loaded: !!data.bots, bot, sessions: [] };
  const steps = (
    (bot as BotRow & { plans?: { steps: { sessionId?: string }[] }[] }).plans ?? []
  ).flatMap((p) => p.steps.map((s) => s.sessionId));
  const ids = new Set(
    [...(bot.sessionIds || []), bot.chatSessionId, also, ...steps].filter(
      (id): id is string => !!id,
    ),
  );
  return { loaded: true, bot, sessions: data.sessions.filter((s) => ids.has(s.id)) };
}
const sameView = (a: BotView, b: BotView) =>
  a.loaded === b.loaded && a.bot === b.bot && sameList(a.sessions, b.sessions);
export function useBotView(botId: string): BotView {
  return useWorkspaceSelect(
    (data) => botView(data, botId ? data.bots?.find((b) => b.id === botId) : undefined),
    sameView,
  );
}
export function useBotViewOfChat(sessionId: string): BotView {
  return useWorkspaceSelect((data) => {
    const chat = sessionIndex(data.sessions).get(sessionId);
    return botView(
      data,
      chat?.kind === "bot-chat" ? data.bots?.find((b) => b.id === chat.botId) : undefined,
      sessionId,
    );
  }, sameView);
}
export const currentBots = () => read().bots ?? noBots;
export const currentWorkspace = () => read();
export function useBots() {
  return useView((data) => data.bots ?? noBots);
}
export function useSuggestions() {
  return useView((data) => data.suggestions ?? noSuggestions);
}
export const refreshBots = () => {
  signals.workspaceChange.send();
  if (!remoteWorkspace) void workspaceStore.refresh();
};

const indexes = new WeakMap<Session[], Map<string, Session>>();
export function earlierChatIds(bots: BotRow[] | undefined, sessionId: string): string[] {
  const bot = bots?.find(
    (b) => b.chatSessionId === sessionId || b.chatHistory?.includes(sessionId),
  );
  if (!bot) return [];
  const ids = bot.chatHistory ?? [];
  const at = ids.indexOf(sessionId);
  return at >= 0 ? ids.slice(0, at) : ids.filter((id) => id !== sessionId);
}
export function sessionIndex(sessions: Session[]) {
  let m = indexes.get(sessions);
  if (!m) {
    m = new Map(sessions.map((s) => [s.id, s]));
    indexes.set(sessions, m);
  }
  return m;
}
const minutes = (at: string | undefined, now: number) => {
  const t = at ? Date.parse(at) : Number.NaN;
  return Number.isFinite(t) ? Math.max(0, Math.floor((now - t) / 60000)) : Number.POSITIVE_INFINITY;
};
const busy = (s?: Session) => !!s && ["running", "queued"].includes(s.status);
export function scopeProjects(bot: Pick<BotRow, "scope" | "projectId">, projects: Project[]) {
  const own = projects.filter((p) => !p.assistant);
  const scope = bot.scope ?? { kind: "projects", ids: [bot.projectId] };
  if (scope.kind === "all") return own;
  if (scope.kind === "orgs") return own.filter((p) => scope.orgs.includes(p.org));
  return own.filter((p) => scope.ids.includes(p.id));
}
export function scopeLabel(bot: Pick<BotRow, "scope" | "projectId">, projects: Project[]) {
  const scope = bot.scope ?? { kind: "projects", ids: [bot.projectId] };
  if (scope.kind === "all") return "전체 프로젝트";
  if (scope.kind === "orgs") return scope.orgs.join(", ");
  return [...new Set(scopeProjects(bot, projects).map((p) => p.org))].join(", ") || "프로젝트 없음";
}
export function taskSessions(bot: BotRow, sessions: Session[]) {
  const index = sessionIndex(sessions);
  return (bot.sessionIds || []).map((id) => index.get(id)).filter((s): s is Session => !!s);
}
export type BotState = {
  mood: BotMood;
  waitingMinutes: number;
  idleMinutes: number;
  line: string;
  at: string;
  waiting?: string;
};
export function botState(bot: BotRow, sessions: Session[], now = Date.now()): BotState {
  const tasks = taskSessions(bot, sessions);
  const chat = bot.chatSessionId ? sessionIndex(sessions).get(bot.chatSessionId) : undefined;
  const latest = [...tasks, ...(chat ? [chat] : [])].sort((a, b) =>
    b.updatedAt.localeCompare(a.updatedAt),
  )[0];
  const at = latest?.updatedAt || "";
  const flowWait = (bot.flows || []).find(
    (f) => f.waiting && (f.status === "draft" || f.waiting.kind !== "decide" || f.waiting.blocking),
  );
  if (flowWait?.waiting) {
    const w = flowWait.waiting;
    const at = flowWait.updatedAt || "";
    const label = {
      approve: "승인 대기",
      decide: "결정 대기",
      todo: "내가 할 일",
      failed: "실패",
      approval: "결정 대기",
    }[w.kind];
    return {
      mood: w.kind === "failed" ? "fail" : "wait",
      waitingMinutes: minutes(at, now),
      idleMinutes: 0,
      line: w.kind === "approve" ? `${flowWait.title} — 승인해 주세요` : w.text,
      at,
      waiting: label,
    };
  }
  const waits = tasks
    .filter((s) => s.status === "waiting" || s.approvals?.length)
    .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt));
  const waiting = waits[0];
  if (waiting) {
    const title = waiting.approvals?.[0]?.title;
    const more = waits.length > 1 ? ` 외 ${waits.length - 1}건` : "";
    return {
      mood: "wait",
      waitingMinutes: minutes(waiting.updatedAt, now),
      idleMinutes: 0,
      line: (title ? `${title} — 확인해 주세요` : `${waiting.title} 확인이 필요해요`) + more,
      at: waiting.updatedAt,
      waiting: "결정 대기",
    };
  }
  const failed = tasks.find(
    (s) =>
      s.status === "failed" &&
      minutes(s.updatedAt, now) < 24 * 60 &&
      !tasks.some((t) => t !== s && t.updatedAt > s.updatedAt) &&
      !(chat && Date.parse(chat.updatedAt) - Date.parse(s.updatedAt) > 10 * 60000),
  );
  if (failed)
    return {
      mood: "fail",
      waitingMinutes: 0,
      idleMinutes: 0,
      line: `실패: ${failed.error?.split("\n")[0] || failed.title}`,
      at: failed.updatedAt,
      waiting: "실패",
    };
  const working = tasks.filter(busy).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
  if (working)
    return {
      mood: "work",
      waitingMinutes: 0,
      idleMinutes: 0,
      line: working.activities?.at(-1)?.text || `${working.title} 진행 중`,
      at: working.updatedAt,
    };
  const done = tasks.find((s) => s.status === "completed" && minutes(s.updatedAt, now) < 5);
  if (done)
    return {
      mood: "done",
      waitingMinutes: 0,
      idleMinutes: 0,
      line: `${done.title} 끝났어요`,
      at: done.updatedAt,
    };
  if (chat && (busy(chat) || chat.status === "waiting"))
    return {
      mood: "think",
      waitingMinutes: 0,
      idleMinutes: 0,
      line: chat?.status === "queued" ? "순서를 기다리는 중…" : "생각 중…",
      at: chat.updatedAt,
    };
  const line = latest
    ? lastReplyLine(latest) || latest.title
    : (bot.responsibility.split("\n")[0] ?? "");
  if (bot.status === "paused")
    return { mood: "paused", waitingMinutes: 0, idleMinutes: 0, line: "일시정지됨", at };
  return { mood: "idle", waitingMinutes: 0, idleMinutes: latest ? minutes(at, now) : 0, line, at };
}
export const botMood = (bot: BotRow, sessions: Session[]) => botState(bot, sessions).mood;
export const waitingMinutes = (bot: BotRow, sessions: Session[]) =>
  botState(bot, sessions).waitingMinutes;
export const idleMinutes = (bot: BotRow, sessions: Session[]) =>
  botState(bot, sessions).idleMinutes;
export type BotTask = { session: Session; project?: Project; info?: BotTaskInfo; elapsed: number };
export function botTasks(
  bot: BotRow,
  sessions: Session[],
  projects: Project[],
  limit = 20,
  now = Date.now(),
): BotTask[] {
  function rank(s: Session) {
    if (busy(s)) return 0;
    return s.status === "waiting" ? 1 : 2;
  }
  return taskSessions(bot, sessions)
    .sort((a, b) => rank(a) - rank(b) || b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, limit)
    .map((session) => {
      const info = bot.taskInfo?.[session.id];
      const start = Date.parse(info?.createdAt || "") || Date.parse(session.updatedAt) || now;
      const end =
        busy(session) || session.status === "waiting" ? now : Date.parse(session.updatedAt) || now;
      return {
        session,
        info,
        project: projects.find((p) => p.id === session.projectId),
        elapsed: Math.max(0, end - start),
      };
    });
}
export { taskTitle } from "./task-title";
export function relativeTime(at: string, now = Date.now()) {
  const t = Date.parse(at);
  if (!Number.isFinite(t)) return "";
  const m = Math.floor((now - t) / 60000);
  if (m < 1) return "방금";
  if (m < 60) return `${m}분`;
  const d = new Date(t);
  const today = new Date(now);
  if (d.toDateString() === today.toDateString())
    return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  return `${d.getMonth() + 1}/${d.getDate()}`;
}
export function duration(ms: number) {
  const m = Math.round(ms / 60000);
  if (m < 1) return "1분 미만";
  if (m < 60) return `${m}분`;
  return `${Math.floor(m / 60)}시간 ${m % 60}분`;
}
export const taskStatusLabel: Record<string, string> = {
  completed: "완료",
  running: "진행 중",
  waiting: "확인 대기",
  queued: "대기 중",
  sleeping: "기다리는 중",
  failed: "실패",
  stopped: "중단",
};
export const botStatusLabel: Record<BotRow["status"], string> = {
  proposed: "만들기 확인 전",
  active: "사용 중",
  paused: "일시정지",
  dismissed: "숨김",
};
export const isBotChat = (s: Pick<Session, "kind">) => s.kind === "bot-chat";
export const mentionOf = (name: string) => (/\s/.test(name) ? `@{${name}}` : `@${name}`);
export function useSyncedProjects() {
  return useView((data) => data.projects);
}

export function botAlerts<
  N extends {
    sourceId: string;
    title: string;
    read: boolean;
    archived: boolean;
    important?: boolean;
    service?: string;
    reason?: string;
    id?: string;
    timestamp?: string;
    context?: { sender: string };
  },
>(bot: Pick<BotRow, "watch" | "status" | "watchAfter" | "watchSince">, items: N[]): N[] {
  const w = bot.watch;
  if (!w || !w.sources?.length || bot.status === "dismissed" || bot.status === "paused") return [];
  const terms = (v?: string) =>
    (v || "")
      .split(",")
      .map((t) => t.trim().toLowerCase())
      .filter(Boolean);
  const from = terms(w.from);
  const subject = terms(w.subject);
  const src = new Set(w.sources);
  const hit = (text: string, list: string[]) =>
    !list.length || list.some((t) => text.toLowerCase().includes(t));
  const since = bot.watchSince ? Date.parse(bot.watchSince) : Number.NaN;
  const important = (n: N) =>
    n.service === "slack"
      ? n.reason === "reply"
      : n.important === true || ["service_impact", "recruiting"].includes(n.reason ?? "");
  return items.filter(
    (n) =>
      !n.read &&
      !n.archived &&
      src.has(n.sourceId) &&
      (!bot.watchAfter ||
        Number(n.id) > (bot.watchAfter[n.sourceId] ?? Number.POSITIVE_INFINITY)) &&
      n.reason !== "hide" &&
      (!w.importantOnly || important(n)) &&
      (Number.isNaN(since) || !n.timestamp || Date.parse(n.timestamp) >= since) &&
      hit(n.context?.sender || "", from) &&
      hit(n.title, subject),
  );
}

export function botWatches(
  bot: Pick<BotRow, "watch" | "status">,
  n: { sourceId: string; title: string; context?: { sender: string } },
) {
  return botAlerts(bot, [{ ...n, read: false, archived: false }]).length > 0;
}
type Handoff = { botId: string; sessionId: string; at: string };
const HANDOFF_KEY = "t2e.bot-handoffs";
export function readHandoffs(): Record<string, Handoff> {
  return readStoredJson(HANDOFF_KEY, {});
}
export function recordHandoff(noticeId: string, h: Handoff) {
  optionalSync(() => {
    const all = readHandoffs();
    all[noticeId] = h;
    const keep = Object.entries(all)
      .sort((a, b) => b[1].at.localeCompare(a[1].at))
      .slice(0, 300);
    writeStoredJson(HANDOFF_KEY, Object.fromEntries(keep));
    signals.botHandoff.send(undefined);
  });
}
export const openBotPage = (botId: string) => signals.openBot.send(botId);

const SEEN_KEY = "t2e.bot-seen";
let seenCache: Record<string, string> | null = null;
function readSeen(): Record<string, string> {
  if (!seenCache) seenCache = readStoredJson<Record<string, string>>(SEEN_KEY, {});
  return seenCache;
}
export function markBotSeen(id: string) {
  if (!id) return;
  const next = { ...readSeen(), [id]: new Date().toISOString() };
  seenCache = next;
  writeStoredJson(SEEN_KEY, next);
  signals.botSeen.send();
}
const subscribeSeen = (l: () => void) => {
  const s = (e: StorageEvent) => {
    if (e.key === SEEN_KEY) {
      seenCache = null;
      l();
    }
  };
  const off = signals.botSeen.on(l);
  window.addEventListener("storage", s);
  return () => {
    off();
    window.removeEventListener("storage", s);
  };
};
export function useBotSeen() {
  return useSyncExternalStore(subscribeSeen, readSeen);
}
const after = (at: string | undefined, seen: string | undefined) => {
  const a = Date.parse(at || "");
  const s = Date.parse(seen || "");
  return !Number.isFinite(s) || (Number.isFinite(a) && a > s);
};
export function unseenAlerts<N extends { timestamp: string }>(alerts: N[], seen?: string) {
  return alerts.filter((n) => after(n.timestamp, seen));
}
export function needsAttention(
  row: { state: BotState; suggestions: number; suggestionAt?: string },
  seen?: string,
) {
  return (
    (!!row.state.waiting && after(row.state.at, seen)) ||
    (row.suggestions > 0 && after(row.suggestionAt, seen))
  );
}
