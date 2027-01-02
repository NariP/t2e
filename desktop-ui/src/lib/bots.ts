import type { BotAvatarSpec, BotMood } from "@/components/bot-avatar";
import type { Text } from "@/features/organizations/language";
import type { Provider } from "@/lib/providers";
import type { Plan } from "@/lib/task-list";
import { useSyncExternalStore } from "react";
import { useStoreWithEqualityFn } from "zustand/traditional";
import { type StoreApi, createStore } from "zustand/vanilla";
import { optionalSync } from "./error-text.ts";
import { useHide, visibleWorkspace } from "./hide-mode";
import { projectBot, projectTaskSessions } from "./project-tasks";
import { lastReplyLine } from "./reply-line";
import { signals } from "./signals";
import { readStoredJson, writeStoredJson } from "./stored";
import { type Project, type Session, type Workspace, remoteWorkspace } from "./workspace";
import { workspaceStore } from "./workspace-store";

export type BotAskKind = "publish" | "merge" | "send" | "delete-outside";
export function botAskOptions(t: Text): { id: BotAskKind; label: string; hint: string }[] {
  return [
    {
      id: "publish",
      label: t("Publish and release", "배포·게시"),
      hint: t(
        "Doesn't ask again before putting documents, packages or settings online.",
        "문서·패키지·설정 등을 외부에 올릴 때 다시 묻지 않아요.",
      ),
    },
    {
      id: "merge",
      label: t("Merge branches", "브랜치 병합"),
      hint: t(
        "Doesn't ask again before merging finished code into the default branch.",
        "작업을 마친 코드를 기본 브랜치에 합칠 때 다시 묻지 않아요.",
      ),
    },
    {
      id: "send",
      label: t("Send and reply outside", "외부 전송·답장"),
      hint: t(
        "Doesn't ask again before sending or replying outside within a set bot flow. (Connector writes are confirmed separately.)",
        "정해진 봇 흐름 안의 외부 전송·답장을 다시 묻지 않아요. (커넥터 쓰기는 별도 확인)",
      ),
    },
    {
      id: "delete-outside",
      label: t("Delete outside the work folder", "작업 폴더 밖 삭제"),
      hint: t(
        "Doesn't ask again before deleting files outside the project folder.",
        "프로젝트 폴더 바깥 파일을 지울 때 다시 묻지 않아요.",
      ),
    },
  ];
}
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
export function autonomyOptions(t: Text): { id: BotAutonomy; label: string; hint: string }[] {
  return [
    {
      id: "quiet",
      label: t("Quiet", "조용히"),
      hint: t(
        "Only records results and doesn't speak first.",
        "결과를 기록만 하고 먼저 말 걸지 않아요.",
      ),
    },
    {
      id: "suggest",
      label: t("Suggest", "제안"),
      hint: t(
        "Suggests the next task as buttons and goes ahead when you choose one.",
        "다음 할 일을 버튼으로 제안하고, 고르면 진행해요.",
      ),
    },
    {
      id: "auto",
      label: t("On its own", "알아서"),
      hint: t(
        "Assigns the next task itself within its scope. Stops and asks after three in a row.",
        "범위 안에서 다음 일을 직접 맡겨요. 세 번 이어지면 멈추고 물어봐요.",
      ),
    },
  ];
}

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
const botViews = new WeakMap<Workspace, Map<string, BotView>>();
function botView(data: Workspace, bot: BotRow | undefined, also?: string): BotView {
  if (also !== undefined || !bot) return readBotView(data, bot, also);
  const cache = botViews.get(data) ?? new Map<string, BotView>();
  botViews.set(data, cache);
  const cached = cache.get(bot.id);
  if (cached) return cached;
  const view = readBotView(data, bot);
  cache.set(bot.id, view);
  return view;
}
function readBotView(data: Workspace, bot: BotRow | undefined, also?: string): BotView {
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
const projectViews = new WeakMap<Workspace, Map<string, BotView>>();
function projectTasks(data: Workspace, projectId: string): BotView {
  const cache = projectViews.get(data) ?? new Map<string, BotView>();
  projectViews.set(data, cache);
  const prior = cache.get(projectId);
  if (prior) return prior;
  const project = data.projects.find((p) => p.id === projectId && !p.assistant);
  const sessions = projectTaskSessions(data.sessions, projectId);
  const selected = new Map((data.bots ?? []).map((b) => [b.id, b]));
  const byTask = new Map(
    (data.bots ?? []).flatMap((b) => b.sessionIds.map((id) => [id, b] as const)),
  );
  const origin = (s: Session) => selected.get(s.botId || "") ?? byTask.get(s.id);
  const bot = sessions.map(origin).find((b) => !!b);
  const taskInfo: Record<string, BotTaskInfo> = {};
  for (const s of sessions) {
    const info = origin(s)?.taskInfo?.[s.id];
    taskInfo[s.id] = info ?? {
      createdAt: s.updatedAt,
      projectId,
      requestId: s.id,
      origin: s.botId || "",
    };
  }
  const view: BotView = {
    loaded: true,
    sessions,
    bot: project
      ? {
          ...projectBot(project, bot),
          sessionIds: sessions.map((s) => s.id),
          taskInfo,
          plans: (data.bots ?? [])
            .flatMap((b) => b.plans ?? [])
            .filter((p) => p.steps.some((st) => st.sessionId && taskInfo[st.sessionId])),
        }
      : undefined,
  };
  cache.set(projectId, view);
  return view;
}
export function useBotView(botId: string, projectId?: string, sessionId?: string): BotView {
  return useWorkspaceSelect((data) => {
    const session = sessionIndex(data.sessions).get(sessionId || "");
    const id = botId || session?.botId;
    if (
      !botId &&
      projectId &&
      data.projects.some(
        (p) => p.id === projectId && !p.assistant && !data.bots?.some((b) => b.id === projectId),
      )
    )
      return projectTasks(data, projectId);
    const chat = data.bots?.find(
      (b) => b.id === id || b.id === projectId || (!!sessionId && b.chatSessionId === sessionId),
    );
    if (chat) return botView(data, chat);
    if (session) return projectTasks(data, session.projectId);
    return botView(data, undefined);
  }, sameView);
}
export function useBotViewOfChat(sessionId: string, projectId?: string): BotView {
  return useWorkspaceSelect((data) => {
    if (projectId) return projectTasks(data, projectId);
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
export function useMentionBots(open: boolean) {
  return useWorkspaceSelect((data) => (open ? (data.bots ?? noBots) : noBots), sameList);
}
const mentionNames = perWorkspace((data) =>
  (data.bots ?? noBots).map((bot) => mentionOf(bot.name)),
);
const emptyNames: string[] = [];
export function useMentionNames(enabled: boolean) {
  return useWorkspaceSelect((data) => (enabled ? mentionNames(data) : emptyNames), sameList);
}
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
export function botState(bot: BotRow, sessions: Session[], t: Text, now = Date.now()): BotState {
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
      approve: t("Waiting for approval", "승인 대기"),
      decide: t("Waiting for a decision", "결정 대기"),
      todo: t("Your to-do", "내가 할 일"),
      failed: t("Failed", "실패"),
      approval: t("Waiting for a decision", "결정 대기"),
    }[w.kind];
    return {
      mood: w.kind === "failed" ? "fail" : "wait",
      waitingMinutes: minutes(at, now),
      idleMinutes: 0,
      line:
        w.kind === "approve"
          ? t("{title} — please approve", "{title} — 승인해 주세요", { title: flowWait.title })
          : w.text,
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
    return {
      mood: "wait",
      waitingMinutes: minutes(waiting.updatedAt, now),
      idleMinutes: 0,
      line: waitLine(t, title, waiting.title, waits.length - 1),
      at: waiting.updatedAt,
      waiting: t("Waiting for a decision", "결정 대기"),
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
      line: t("Failed: {reason}", "실패: {reason}", {
        reason: failed.error?.split("\n")[0] || failed.title,
      }),
      at: failed.updatedAt,
      waiting: t("Failed", "실패"),
    };
  const working = tasks.filter(busy).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
  if (working)
    return {
      mood: "work",
      waitingMinutes: 0,
      idleMinutes: 0,
      line:
        working.activities?.at(-1)?.text ||
        t("{title} in progress", "{title} 진행 중", { title: working.title }),
      at: working.updatedAt,
    };
  const done = tasks.find((s) => s.status === "completed" && minutes(s.updatedAt, now) < 5);
  if (done)
    return {
      mood: "done",
      waitingMinutes: 0,
      idleMinutes: 0,
      line: t("{title} is done", "{title} 끝났어요", { title: done.title }),
      at: done.updatedAt,
    };
  if (chat && (busy(chat) || chat.status === "waiting"))
    return {
      mood: "think",
      waitingMinutes: 0,
      idleMinutes: 0,
      line:
        chat?.status === "queued"
          ? t("Waiting for its turn…", "순서를 기다리는 중…")
          : t("Thinking…", "생각 중…"),
      at: chat.updatedAt,
    };
  const line = latest
    ? lastReplyLine(latest) || latest.title
    : (bot.responsibility.split("\n")[0] ?? "");
  if (bot.status === "paused")
    return {
      mood: "paused",
      waitingMinutes: 0,
      idleMinutes: 0,
      line: t("Paused", "일시정지됨"),
      at,
    };
  return { mood: "idle", waitingMinutes: 0, idleMinutes: latest ? minutes(at, now) : 0, line, at };
}
export const waitingMinutes = (bot: BotRow, sessions: Session[], t: Text) =>
  botState(bot, sessions, t).waitingMinutes;
export const idleMinutes = (bot: BotRow, sessions: Session[], t: Text) =>
  botState(bot, sessions, t).idleMinutes;
function waitLine(t: Text, approval: string | undefined, task: string, more: number) {
  if (approval && more > 0)
    return t("{title} — please review, and {count} more", "{title} — 확인해 주세요 외 {count}건", {
      title: approval,
      count: more,
    });
  if (approval) return t("{title} — please review", "{title} — 확인해 주세요", { title: approval });
  if (more > 0)
    return t("{title} needs review, and {count} more", "{title} 확인이 필요해요 외 {count}건", {
      title: task,
      count: more,
    });
  return t("{title} needs review", "{title} 확인이 필요해요", { title: task });
}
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
export function relativeTime(text: Text, at: string, now = Date.now()) {
  const t = Date.parse(at);
  if (!Number.isFinite(t)) return "";
  const m = Math.floor((now - t) / 60000);
  if (m < 1) return text("Just now", "방금");
  if (m < 60) return text("{minutes} min", "{minutes}분", { minutes: m });
  const d = new Date(t);
  const today = new Date(now);
  if (d.toDateString() === today.toDateString())
    return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  return `${d.getMonth() + 1}/${d.getDate()}`;
}
export function duration(text: Text, ms: number) {
  const m = Math.round(ms / 60000);
  if (m < 1) return text("Under 1 min", "1분 미만");
  if (m < 60) return text("{minutes} min", "{minutes}분", { minutes: m });
  return text("{hours} hr {minutes} min", "{hours}시간 {minutes}분", {
    hours: Math.floor(m / 60),
    minutes: m % 60,
  });
}
function taskStatusLabels(t: Text): Record<string, string> {
  return {
    completed: t("Done", "완료"),
    running: t("In progress", "진행 중"),
    waiting: t("Waiting for review", "확인 대기"),
    queued: t("Waiting", "대기 중"),
    sleeping: t("Waiting to continue", "기다리는 중"),
    failed: t("Failed", "실패"),
    stopped: t("Stopped", "중단"),
  };
}
export const taskStatusLabel = (t: Text, status: string): string | undefined =>
  taskStatusLabels(t)[status];
export function botStatusLabel(t: Text, status: BotRow["status"]): string {
  switch (status) {
    case "proposed":
      return t("Not yet confirmed", "만들기 확인 전");
    case "active":
      return t("In use", "사용 중");
    case "paused":
      return t("Paused", "일시정지");
    default:
      return t("Hidden", "숨김");
  }
}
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
