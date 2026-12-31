import { invoke } from "@tauri-apps/api/core";
import type { BotAskKind, BotRow } from "./bots";
import { classifiedPrompt } from "./connector-actions";
import { type DecisionRow, decisionQuestions } from "./decision-format";
import { currentText, textError } from "./translation.ts";

import { ORGS, currentOrg, subscribeOrganizations } from "./orgs";
import type { Provider } from "./providers";
import type { DecisionRecord, Project, Session } from "./workspace";
import type { SyncRequest, SyncResponse } from "./workspace-sync";

type Thread = Pick<
  Session,
  | "featureId"
  | "featureBranch"
  | "waitingForFeature"
  | "leftover"
  | "settled"
  | "planId"
  | "planTitle"
> & {
  taskParent?: string | null;
  taskRequest?: string | null;
  detailKey?: string;
  historyKey?: number;
  remoteId?: string;
  reviewOnly?: boolean;
  interrupted?: boolean;
  id: string;
  projectId: string;
  org: string;
  spaceKind: string;
  title: string;
  archived: boolean;
  runner: Provider | null;
  model: string | null;
  effort: string | null;
  botId: string | null;
  status: string | null;
  runId?: string;
  runModel?: string | null;
  loginCodeStatus?: string;
  settingsHistory?: Session["settingsHistory"];
  updatedAt: string | null;
  permission: "allow" | "ask" | "risky";
};
type NativeBot = {
  next?: BotRow["next"];
  ask?: BotAskKind[];
  definition?: { duty: string; skills: string[]; projects: string[] };
  revision?: number;
  paused?: boolean;
  watchAfter?: Record<string, number>;
  watchSeen?: string[];
  autonomous?: boolean;
  dailyReport?: BotRow["dailyReport"];
  meta?: Pick<BotRow, "autonomy" | "watch" | "avatar">;
  plans?: BotRow["plans"];
  id: string;
  org: string;
  status?: "proposed";
  projectId?: string;
  name: string;
  runner: Provider | null;
  memory: string;
};
type PendingDecision = DecisionRow & {
  org?: string;
  thread: string;
  options?: {
    repository?: string;
    operation?: unknown;
    purpose?: unknown;
    presentation?: Session["approvals"][number]["presentation"];
    code?: Session["approvals"][number]["code"];
  } | null;
};
type Index = {
  suggestionKey?: number;
  projects: Project[];
  sessions: Thread[];
  bots: NativeBot[];
  approvals?: PendingDecision[];
};
type Page = {
  reporting?: boolean;
  cursor: { message: number; edit: number };
  more: boolean;
  messages: {
    id: number;
    role: string;
    text: string;
    request?: string | null;
    run?: string | null;
    model?: string | null;
    internal?: boolean;
    notices?: number[] | null;
    reports?: Message["reports"];
    attachments?: Session["messages"][number]["attachments"];
  }[];
  context?: {
    used: number | null;
    window: number | null;
    cached: number | null;
    input: number | null;
  } | null;
};
type Message = Session["messages"][number];
type History = {
  detailKey?: string;
  historyKey?: number;
  cursor: Page["cursor"];
  messages: Message[];
  positions: Map<string, number>;
  controls?: string;
  decisions?: string;
};
const epoch = crypto.randomUUID();
const histories = new Map<string, History>();
let hiddenBots = new Set<string>();
let index: Index = { projects: [], sessions: [], bots: [] };
let rawIndex = index;
let lastBots: string | undefined;
let summaries = new Map<string, Session>();
let revision = 0;
let fingerprint: string | undefined;
subscribeOrganizations(() => {
  fingerprint = undefined;
});
const query = <T>(request: Record<string, unknown>) => invoke<T>("workspace_query", { request });
function todayName() {
  const t = currentText();
  return t("Today", "오늘");
}
export function setHiddenBots(rows: string[]) {
  const next = new Set(rows);
  if (next.size === hiddenBots.size && [...next].every((id) => hiddenBots.has(id))) return;
  hiddenBots = next;
  fingerprint = undefined;
}

type Lineage = Map<string, { bot: string; parent?: string; request: string }>;
function taskLineage(threads: Thread[]): Lineage {
  const children = new Map<string, Thread[]>();
  for (const row of threads) {
    if (!row.taskParent) continue;
    const group = children.get(row.taskParent);
    if (group) group.push(row);
    else children.set(row.taskParent, [row]);
  }
  const lineage: Lineage = new Map();
  let frontier = threads.filter((row) => row.botId && row.spaceKind !== "bot" && !row.archived);
  for (const row of frontier)
    lineage.set(row.id, { bot: row.botId ?? "", request: row.taskRequest ?? "" });
  for (let depth = 0; frontier.length && depth < 6; depth++) {
    const parents = frontier;
    frontier = [];
    for (const row of parents) {
      const own = lineage.get(row.id);
      if (!own) continue;
      for (const child of children.get(row.id) ?? []) {
        if (child.org !== row.org || lineage.has(child.id) || child.spaceKind === "bot") continue;
        lineage.set(child.id, { bot: own.bot, parent: row.id, request: child.taskRequest ?? "" });
        if (!child.archived) frontier.push(child);
      }
    }
  }
  return lineage;
}
const taskStatus: Record<string, string> = {
  ready: "queued",
  done: "completed",
  archived: "completed",
  cancelled: "stopped",
};
function sessionKind(spaceKind: string, botId: string | undefined): Session["kind"] {
  if (spaceKind === "bot") return "bot-chat";
  return botId ? "bot-task" : "";
}

function permissionMode(permission: Thread["permission"]): Session["permissionMode"] {
  if (permission === "allow") return "bypass";
  return permission === "ask" ? "ask" : "guarded";
}

function session(
  row: Thread,
  lineage?: Lineage,
  approvalsByThread?: Map<string, Session["approvals"]>,
): Session {
  const botId =
    row.spaceKind === "bot" ? row.projectId : (row.botId ?? lineage?.get(row.id)?.bot ?? undefined);
  return {
    id: row.id,
    projectId: row.projectId,
    featureId: row.featureId,
    featureBranch: row.featureBranch,
    waitingForFeature: row.waitingForFeature,
    leftover: row.leftover,
    settled: row.settled,
    planId: row.planId,
    planTitle: row.planTitle,
    title: row.title,
    archived: row.archived,
    provider: row.runner ?? "claude",
    model: row.model,
    effort: row.effort,
    botId,
    kind: sessionKind(row.spaceKind, botId),
    status: taskStatus[row.status ?? ""] ?? row.status ?? "idle",
    runId: row.runId,
    runModel: row.runModel,
    loginCodeStatus: row.loginCodeStatus,
    updatedAt: row.updatedAt ?? "",
    permissionMode: permissionMode(row.permission),
    summaryOnly: true,
    settingsHistory: row.settingsHistory ?? [],
    messages: [],
    activities: [],
    approvals: approvalsByThread?.get(row.id) ?? [],
    remoteId: row.remoteId ?? null,
    reviewOnly: row.reviewOnly ?? false,
    interrupted: row.interrupted ?? false,
    context: "",
    usage: null,
    error: null,
  };
}
function botStatus(row: NativeBot): BotRow["status"] {
  if (row.paused) return "paused";
  return row.status === "proposed" ? "proposed" : "active";
}

function bot(row: NativeBot, sessions: Session[], order: number, lineage?: Lineage): BotRow {
  const chats = sessions.filter((s) => s.kind === "bot-chat");
  const tasks = sessions.filter((s) => s.kind === "bot-task");
  return {
    id: row.id,
    key: row.id,
    next: row.next ?? [],
    name: row.name,
    org: row.org,
    projectId: row.projectId ?? row.id,
    provider: row.runner ?? "claude",
    scope: row.definition?.projects?.length
      ? { kind: "projects", ids: row.definition.projects }
      : { kind: "orgs", orgs: [row.org] },
    memory: row.memory,
    ask: row.ask ?? [],
    status: botStatus(row),
    responsibility: row.definition?.duty ?? "",
    reason: "",
    skills: row.definition?.skills ?? [],
    revision: row.revision ?? 0,
    sessionIds: tasks.map((s) => s.id),
    chatSessionId: chats[0]?.id,
    chatHistory: chats.map((s) => s.id),
    taskInfo: Object.fromEntries(
      tasks.map((s) => {
        const link = lineage?.get(s.id);
        return [
          s.id,
          {
            projectId: s.projectId,
            requestId: link?.request ?? "",
            createdAt: "",
            origin: "",
            parent: link?.parent,
          },
        ];
      }),
    ),
    dailyReport: row.dailyReport ?? { enabled: false, time: "18:00" },
    autonomy: row.meta?.autonomy ?? (row.autonomous ? "auto" : "suggest"),
    avatar: row.meta?.avatar,
    watch: row.meta?.watch,
    watchAfter: row.watchAfter,
    watchSeen: row.watchSeen,
    chain: 0,
    order,
    plans: row.plans ?? [],
  };
}
function approvalText(kind: string, prompt: string) {
  if (kind === "question") return { title: prompt, details: "" };
  const [title = "", ...rest] = prompt.split("\n");
  return { title, details: rest.join("\n").trim() };
}
function toApproval(d: PendingDecision): Session["approvals"][number] {
  if (d.kind === "gitConnection")
    return {
      id: d.id,
      kind: d.kind,
      org: d.org,
      repository: d.options?.repository,
      title: d.prompt,
      details: "",
    };
  if (d.kind === "loginCode")
    return { id: d.id, kind: d.kind, title: d.prompt, details: "", code: d.options?.code };
  const classified = d.kind === "approval" ? classifiedPrompt(d.prompt, d.options) : null;
  const questions = decisionQuestions(d);
  return {
    id: d.id,
    kind: d.kind,
    ...(classified?.operation ? classified : approvalText(d.kind, d.prompt)),
    ...(d.options?.presentation ? { presentation: d.options.presentation } : {}),
    ...(d.options?.purpose === "createProject" ? { purpose: "createProject" as const } : {}),
    ...(questions ? { questions } : {}),
  };
}

function groupApprovals(decisions: PendingDecision[]) {
  const byThread = new Map<string, Session["approvals"]>();
  for (const decision of decisions) {
    const group = byThread.get(decision.thread);
    const item = toApproval(decision);
    if (group) group.push(item);
    else byThread.set(decision.thread, [item]);
  }
  return byThread;
}

function feedCursor(history: History, cursor: Page["cursor"]) {
  const oldest = history.messages.length ? Number(history.messages[0]?.id) : undefined;
  return { cursor, oldest };
}

async function readDetail(
  metadata: Session,
  reset: boolean,
  metaChanged: boolean,
  thread?: Thread,
) {
  const id = metadata.id;
  const cached = histories.get(id);
  const prior = reset || cached?.historyKey !== thread?.historyKey ? undefined : cached;
  if (
    prior &&
    !metaChanged &&
    thread?.detailKey !== undefined &&
    prior.detailKey === thread.detailKey
  )
    return;
  const read = (args: Record<string, unknown>) => query<Page>({ kind: "messageFeed", id, ...args });
  const pageRequest = read(prior ? feedCursor(prior, prior.cursor) : {});
  const [firstPage, queue, decisions, reported, recent] = await Promise.all([
    pageRequest,
    query<{ id: number; text: string; state: string; error: string; request?: string | null }[]>({
      kind: "followups",
      id,
    }),
    query<PendingDecision[]>({
      kind: "pendingDecisions",
      thread: id,
    }),
    query<{ id: number; text: string; detail: string }[]>({ kind: "activities", id }),
    query<DecisionRecord[]>({ kind: "recentDecisions", thread: id }),
  ]);
  let page = firstPage;
  const followUps = queue.map((row) => ({
    message: {
      id: String(row.id),
      text: row.text,
      role: "user",
      request: row.request ?? undefined,
    },
    state:
      ({ ready: "pending", held: "editing" } as Record<string, string>)[row.state] ?? row.state,
    immediate: false,
    error: row.error,
  }));
  const approvals = decisions.map(toApproval);
  const activities = reported.map((row) => ({ text: row.text, detail: row.detail }));
  const meter = firstPage.context;
  const usage = meter
    ? {
        context: { usedTokens: meter.used, windowTokens: meter.window },
        cache_read_input_tokens: meter.cached,
        input_tokens: meter.input,
      }
    : null;
  const reporting = firstPage.reporting;
  const decisionVersion = JSON.stringify(recent);
  const controlVersion = JSON.stringify([
    reporting,
    usage,
    followUps,
    approvals,
    activities,
    decisionVersion,
  ]);
  let cursor = page.cursor;
  const chunks = [page.messages];
  while (page.more && page.messages.length) {
    page = await read(prior ? feedCursor(prior, page.cursor) : { before: page.messages[0]?.id });
    if (prior) {
      cursor = page.cursor;
      chunks.push(page.messages);
    } else chunks.unshift(page.messages);
  }
  const history: History = prior ?? { messages: [], positions: new Map<string, number>(), cursor };
  const changes = new Map<number, Message>();
  for (const chunk of chunks)
    for (const row of chunk) {
      const key = String(row.id);
      const index = history.positions.get(key) ?? history.messages.length;
      const old = history.messages[index];
      const attachments = row.attachments?.length ? row.attachments : undefined;
      const request = row.request ?? undefined;
      const notices = row.notices?.length ? row.notices.map(String) : undefined;
      if (
        old?.text === row.text &&
        old.role === row.role &&
        old.request === request &&
        old.internal === row.internal &&
        JSON.stringify(old.notices) === JSON.stringify(notices) &&
        JSON.stringify(old.reports) === JSON.stringify(row.reports ?? undefined) &&
        JSON.stringify(old.attachments) === JSON.stringify(attachments)
      )
        continue;
      const message = {
        id: key,
        role: row.role,
        text: row.text,
        internal: row.internal,
        notices,
        reports: row.reports ?? undefined,
        ...(row.run ? { run: row.run, model: row.model } : {}),
        request,
        attachments,
      };
      history.positions.set(key, index);
      history.messages[index] = message;
      changes.set(index, message);
    }
  history.cursor = cursor;
  history.detailKey = thread?.detailKey;
  history.historyKey = thread?.historyKey;
  histories.set(id, history);
  if (prior && !changes.size && !metaChanged && history.controls === controlVersion) return;
  history.controls = controlVersion;
  const decisionsChanged = !prior || history.decisions !== decisionVersion;
  history.decisions = decisionVersion;
  return {
    id,
    metadata: {
      ...metadata,
      reporting,
      followUps,
      approvals,
      activities,
      usage,
      ...(decisionsChanged ? { decisions: recent } : {}),
    },
    reset: !prior,
    messageCount: history.messages.length,
    messages: [...changes].map(([index, message]) => ({ index, message })),
  };
}
function mergeRows<T extends { id: string }>(old: T[], changed: T[], order?: string[]) {
  const items = new Map(old.map((row) => [row.id, row]));
  for (const row of changed) items.set(row.id, row);
  return order
    ? order.map((id) => items.get(id)).filter((row): row is T => !!row)
    : [...items.values()];
}
export async function readWorkspace(request: SyncRequest): Promise<SyncResponse> {
  const reset = request.epoch !== epoch;
  const details = Object.keys(request.details);
  const previous = reset ? undefined : fingerprint;
  const list = await invoke<{
    revision: string;
    rows?: Index;
    patch?: boolean;
    order?: SyncResponse["order"];
  }>("workspace_query", {
    request: { kind: "rendererIndex" },
    summary: true,
    known: details.length ? JSON.stringify({ details, revision: previous }) : previous,
  });
  const next: SyncResponse = { epoch, revision, reset, projects: [], sessions: [], details: [] };
  const changed = new Set<string>();
  if (list.rows) {
    const native = list.patch
      ? {
          projects: mergeRows(rawIndex.projects, list.rows.projects, list.order?.projects),
          sessions: mergeRows(rawIndex.sessions, list.rows.sessions, list.order?.sessions),
          approvals: list.rows.approvals ?? rawIndex.approvals,
          bots: list.rows.bots ?? rawIndex.bots,
        }
      : list.rows;
    rawIndex = native;
    const orgs = new Set(ORGS.map((row) => row.id));
    const projects = native.projects.filter((row) => orgs.has(row.org));
    const bots = native.bots.filter((row) => orgs.has(row.org) && !hiddenBots.has(row.id));
    const threads = native.sessions.filter(
      (row) =>
        (orgs.has(row.org) || (row.spaceKind === "today" && !row.org)) &&
        !hiddenBots.has(row.projectId) &&
        !hiddenBots.has(row.botId ?? ""),
    );
    const lineage = taskLineage(threads);
    const approvalsByThread = groupApprovals(native.approvals ?? []);
    const mapped = new Map<string, Session>();
    for (const row of threads) {
      const item = session(row, lineage, approvalsByThread);
      const old = summaries.get(row.id);
      if (reset || !old || JSON.stringify(item) !== JSON.stringify(old)) {
        next.sessions.push(item);
        changed.add(row.id);
      }
      mapped.set(row.id, item);
    }
    const oldProjects = new Map(index.projects.map((p) => [p.id, JSON.stringify(p)]));
    const byBot = new Map<string, Session[]>();
    for (const item of mapped.values())
      if (item.botId) {
        const rows = byBot.get(item.botId);
        if (rows) rows.push(item);
        else byBot.set(item.botId, [item]);
      }

    const spaces: Project[] = [
      ...projects,
      ...[
        ...new Map(
          threads
            .filter((t) => t.spaceKind === "today")
            .map((t) => [
              t.projectId,
              {
                id: t.projectId,
                name: todayName(),
                org: t.org || (t.spaceKind === "today" ? "all" : ""),
                path: "",
                assistant: t.spaceKind === "today",
              },
            ]),
        ).values(),
      ],
    ];
    next.projects = spaces.filter((p) => reset || oldProjects.get(p.id) !== JSON.stringify(p));
    if (reset || !list.patch || list.order) {
      next.order = { projects: spaces.map((p) => p.id), sessions: threads.map((t) => t.id) };
      next.orderKey = list.revision;
    }
    const mappedBots = bots.map((b, order) => bot(b, byBot.get(b.id) ?? [], order, lineage));
    const botKey = JSON.stringify([list.rows.suggestionKey, mappedBots]);
    if (reset || lastBots !== botKey) {
      next.bots = mappedBots;
      next.botsRevision = revision + 1;
      lastBots = botKey;
    }
    summaries = mapped;
    index = { projects: spaces, bots, sessions: threads };
  }
  for (const id of histories.keys())
    if (!(id in request.details) || !summaries.has(id)) histories.delete(id);
  const patches = await Promise.all(
    Object.entries(request.details).map(([id, cursor]) => {
      const metadata = summaries.get(id);
      return metadata
        ? readDetail(
            metadata,
            reset || cursor === null,
            changed.has(id),
            index.sessions.find((row) => row.id === id),
          )
        : undefined;
    }),
  );
  next.details = patches.filter((value) => value !== undefined);
  if (list.rows || next.details.length) revision++;
  next.revision = revision;
  fingerprint = list.revision;
  return next;
}
export async function workspaceSnapshot() {
  const rows = await query<Index>({ kind: "rendererIndex" });
  const orgs = new Set(ORGS.map((row) => row.id));
  const projects = rows.projects.filter((p) => orgs.has(p.org));
  const approvalsByThread = groupApprovals(rows.approvals ?? []);
  const sessions = rows.sessions
    .filter(
      (t) =>
        (orgs.has(t.org) || (t.spaceKind === "today" && !t.org)) &&
        !hiddenBots.has(t.projectId) &&
        !hiddenBots.has(t.botId ?? ""),
    )
    .map((row) => session(row, undefined, approvalsByThread));
  const bots = rows.bots
    .filter((b) => orgs.has(b.org) && !hiddenBots.has(b.id))
    .map((b, order) =>
      bot(
        b,
        sessions.filter((s) => s.botId === b.id),
        order,
      ),
    );
  return { projects, sessions, bots };
}
export const visibleOrganizations = () =>
  ORGS.filter((row) => currentOrg === "all" || row.id === currentOrg);

function spaceOwner(space: string) {
  if (space === "today") return "personal";
  if (space.startsWith("today:")) return space.slice(6);
  return (
    index.projects.find((project) => project.id === space)?.org ??
    index.bots.find((bot) => bot.id === space)?.org
  );
}

export function botOwner(space: string) {
  const owner = spaceOwner(space);
  if (!owner || !ORGS.some((org) => org.id === owner))
    throw textError((t) =>
      t("This organization's bot can't be opened.", "이 조직의 봇을 열 수 없어요."),
    );
  return owner;
}
