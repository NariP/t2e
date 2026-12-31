import type { Text } from "@/features/organizations/language";
import { tierLabel } from "./model-tiers.ts";
export type PlanStep = {
  id: string;
  title: string;
  after: string[];
  sessionId?: string | null;
  planId?: string;
  planTitle?: string;
};
export type Plan = { id: string; title: string; createdAt: string; steps: PlanStep[] };
import { terms } from "./recognition.ts";
import { isInterrupted } from "./session-status.ts";
import { activityText } from "./task-now.ts";
import { taskTitle } from "./task-title.ts";
import type { Session } from "./workspace";

export type TaskState =
  | "warn"
  | "analyze"
  | "review"
  | "run"
  | "fix"
  | "wait"
  | "fail"
  | "stopped"
  | "done"
  | "unfinished"
  | "unreported"
  | "unchecked"
  | "settled";
function stateLabels(t: Text): Record<TaskState, string> {
  return {
    warn: t("Needs attention", "확인 필요"),
    analyze: t("Analyzing", "분석 중"),
    review: t("Reviewing", "점검 중"),
    run: t("In progress", "진행 중"),
    fix: t("Fixing", "수정 중"),
    wait: t("Waiting", "대기"),
    fail: t("Failed", "실패"),
    stopped: t("Stopped", "중단됨"),
    done: t("Done", "완료"),
    unfinished: t("Unfinished", "미완료"),
    unreported: t("No report", "보고 없음"),
    unchecked: t("Not checked", "확인 안 됨"),
    settled: t("Dropped", "그만둠"),
  };
}
export const stateLabel = (t: Text, state: TaskState) => stateLabels(t)[state];
export const stateTone: Record<
  TaskState,
  "warning" | "review" | "info" | "neutral" | "error" | "success"
> = {
  warn: "warning",
  analyze: "review",
  review: "review",
  run: "info",
  fix: "info",
  wait: "neutral",
  fail: "error",
  stopped: "neutral",
  done: "success",
  unfinished: "warning",
  unreported: "neutral",
  unchecked: "review",
  settled: "neutral",
};
const OPEN: TaskState[] = ["warn", "analyze", "review", "run", "fix", "wait"];
export const isOpen = (s: TaskState) => OPEN.includes(s);
const LEFT: TaskState[] = ["unfinished", "unreported", "unchecked"];
export const isLeft = (s: TaskState) => LEFT.includes(s);

type Info = {
  createdAt: string;
  parent?: string;
  tier?: string;
  projectId?: string;
  prompt?: string;
  gate?: { state: string };
};
type BotLike = { sessionIds?: string[]; taskInfo?: Record<string, Info>; plans?: Plan[] };
export type TaskRow = {
  branch?: string;
  left?: string[];
  leftCount?: number;
  planId?: string;
  planTitle?: string;
  planDone?: number;
  planTotal?: number;
  id: string;
  title: string;
  stage: string;
  isDesignReview?: boolean;
  state: TaskState;
  sessionId?: string;
  projectId?: string;
  parentId?: string;
  depth: number;
  createdAt?: string;
  endedAt?: string;
  now: string;
  tier?: string;
  interrupted?: boolean;
  canHandBack?: boolean;
};

export function stateOf(s: Session, info?: Info): TaskState {
  const gate = info?.gate?.state;
  const ended = s.status === "completed" || s.status === "failed" || s.status === "stopped";
  if (s.waitingForFeature && !ended) return "wait";
  if (s.status === "waiting" || (s.approvals?.length ?? 0) > 0) return "warn";
  if (gate === "reviewing") return "review";
  if (gate === "fixing") return "fix";
  if (s.status === "failed") return "fail";
  if (s.status === "stopped") return "stopped";
  if (
    s.status === "queued" ||
    s.status === "sleeping" ||
    (s.status !== "running" && s.followUps?.length)
  )
    return "wait";
  if (s.status === "running") {
    if (info?.tier === "design") return "analyze";
    if (info?.tier === "review") return "review";
    return "run";
  }
  if (s.status !== "completed") return "stopped";
  const kind = s.leftover?.kind as TaskState | undefined;
  if (kind && isLeft(kind)) return kind;
  return s.settled ? "settled" : "done";
}

const lead = String.raw`(?:${terms("task_user")}\s*${terms("task_user_labels")}|${terms("task_leads")})`;
const HEAD = new RegExp(String.raw`^${terms("task_headers")}\s*(\([^)]*\))?\s*[:：]`, "iu");
const LEAD = new RegExp(
  String.raw`^(?:${lead}|${terms("task_todo")})\s*(\([^)]*\))?\s*[:：]\s*`,
  "iu",
);
const BARE = new RegExp(String.raw`^${lead}\s*(\([^)]*\))?$`, "iu");
const prohibition = `(?:${terms("task_ban")}|${terms("task_prohibitions")})`;
const shortLimit = new RegExp(
  String.raw`(?:${terms("task_only")}|${terms("task_limits")}|${prohibition})\.?$`,
  "iu",
);
const explicitProhibition = new RegExp(
  String.raw`${prohibition}\.?$|^${terms("task_prohibitions", "en")}\s+`,
  "iu",
);
const bracketLimit = new RegExp(String.raw`(?:${terms("task_only")}|${terms("task_ban")})$`, "iu");
const stagePrefix = new RegExp(String.raw`^${terms("task_stages")}\s*[:：]\s*`, "iu");
const asDirected = new RegExp(
  String.raw`(?:^\S{0,12}?(\([^)]*\))?${terms("task_as", "ko")}\s+|^(?:\S{1,12}\s+)?${terms("task_as", "en")}\s+)`,
  "iu",
);
const qualifiers = new RegExp(String.raw`\s*${terms("task_qualifiers")}\s*`, "giu");
const PATH = /(^|[\s("'])((?:~|[\w.-]+)?(?:\/[\w.-]+)*\/[\w.-]*[\w-])\/?/g;
const lastName = (path: string) => {
  const name = path.split("/").pop() ?? "";
  return /[a-z]{2}/i.test(name) ? name : path;
};

function isProhibitionClause(line: string): boolean {
  const isShortLimit = line.length <= 14 && shortLimit.test(line);
  const isExplicitProhibition = explicitProhibition.test(line);
  return isShortLimit || isExplicitProhibition;
}

export function promptTitle(text: string): string {
  for (const raw of text.split(/\n+|(?<=[.!?。])\s+/)) {
    let line = raw.trim();
    if (!line || HEAD.test(line)) continue;
    const bracket = /^\[([^\]]*)\]?\s*(.*)$/.exec(line);
    if (bracket) {
      const inside = (bracket[1] ?? "").split(" — ")[0] ?? "";
      line = bracketLimit.test(inside.split(/[,，]/)[0]?.trim() || "")
        ? (bracket[2] ?? "")
        : inside;
    }
    line = line
      .replace(LEAD, "")
      .replace(/`|\*\*/g, "")
      .replace(PATH, (_, before: string, path: string) => before + lastName(path))
      .replace(/\(\s*\)/g, "")
      .replace(/^["'“‘「]+|["'”’」]+$/g, "");
    line = line.replace(stagePrefix, "").replace(asDirected, "");
    line = line
      .replace(qualifiers, " ")
      .replace(/^[\s,.:·\-—]+|[\s,.:·\-—]+$/g, "")
      .replace(/\s+/g, " ");
    if (isProhibitionClause(line)) continue;
    if (line.length >= 4) return line;
  }
  return "";
}
const firstPrompt = (s: Session, prompt?: string) =>
  prompt || s.messages?.find((m) => m.role === "user" && !m.internal)?.text || "";
export function rowTitle(s: Session, t: Text, prompt?: string): string {
  const fromTitle = taskTitle(s.title);
  const fromTitleClean = promptTitle(fromTitle);
  const shouldReadPrompt =
    /…$/.test(s.title) ||
    BARE.test(fromTitle) ||
    HEAD.test(fromTitle) ||
    LEAD.test(fromTitle) ||
    /~\//.test(fromTitle) ||
    fromTitle.length < 4 ||
    !fromTitleClean;
  if (shouldReadPrompt) {
    const fromPrompt = promptTitle(firstPrompt(s, prompt));
    if (fromPrompt) return fromPrompt;
  }
  return fromTitleClean || fromTitle || t("Task", "작업");
}

export type TaskRows = { open: TaskRow[]; failed: TaskRow[]; left: TaskRow[]; done: TaskRow[] };
export const noTasks: TaskRows = { open: [], failed: [], left: [], done: [] };
export function taskRows(bot: BotLike, sessions: Session[], t: Text): TaskRows {
  const index = new Map(sessions.map((s) => [s.id, s]));
  const info = bot.taskInfo || {};
  const rows = new Map<string, TaskRow>();
  for (const sid of bot.sessionIds || []) {
    const s = index.get(sid);
    const i = info[sid];
    if (!s || !i) continue;
    const state = stateOf(s, i);
    const interrupted = isInterrupted(s);
    rows.set(sid, {
      id: sid,
      title: rowTitle(s, t, i.prompt),
      stage: tierLabel(t, i.tier) || "",
      state,
      sessionId: sid,
      branch: s.featureBranch || undefined,
      left: isLeft(state) ? s.leftover?.items : undefined,
      leftCount: isLeft(state) ? s.leftover?.count : undefined,
      planId: s.planId || undefined,
      planTitle: s.planTitle || undefined,
      projectId: s.projectId,
      parentId: i.parent && info[i.parent] ? i.parent : undefined,
      depth: 0,
      createdAt: i.createdAt,
      endedAt: isOpen(state) ? undefined : s.updatedAt,
      now: nowLine(s, t),
      tier: i.tier,
      interrupted,
      canHandBack: interrupted && !i.parent,
    });
  }
  for (const r of rows.values())
    if (r.tier === "review" && r.parentId) {
      const p = rows.get(r.parentId);
      if (p) {
        r.title = p.title;
        r.stage = t("Design review", "설계 점검");
        r.isDesignReview = true;
      }
    }
  for (const plan of bot.plans || []) {
    const fields = {
      planId: plan.id,
      planTitle: plan.title,
      planTotal: plan.steps.length,
      planDone: plan.steps.filter(
        (step) => step.sessionId && index.get(step.sessionId)?.status === "completed",
      ).length,
    };
    if (!plan.steps.some((step) => step.sessionId && rows.has(step.sessionId))) continue;
    const idOf = (stepId: string) => {
      const st = plan.steps.find((x) => x.id === stepId);
      return st?.sessionId && rows.has(st.sessionId) ? st.sessionId : `plan:${plan.id}:${stepId}`;
    };
    for (const st of plan.steps) {
      const id = idOf(st.id);
      const existing = rows.get(id);
      if (existing) {
        Object.assign(existing, fields);
        existing.title = st.title;
        if (st.after[0] && !existing.parentId) existing.parentId = idOf(st.after[0]);
        continue;
      }
      const after = st.after.map((a) => plan.steps.find((x) => x.id === a)?.title || a);
      rows.set(id, {
        id,
        ...fields,
        title: st.title,
        stage: after.length
          ? t("Starts after {steps}", "{steps} 끝나면 시작", { steps: after.join(", ") })
          : t("Not assigned yet", "아직 안 맡김"),
        state: "wait",
        parentId: st.after[0] ? idOf(st.after[0]) : undefined,
        depth: 0,
        now: after.length
          ? t(
              "Starts when the earlier task ({steps}) ends.",
              "앞 task({steps})가 끝나면 시작해요.",
              { steps: after.join(", ") },
            )
          : t("Not assigned yet.", "아직 맡기지 않았어요."),
      });
    }
  }
  const assigned = [...rows.values()];
  const counts = new Map<string, { done: number; total: number }>();
  for (const row of assigned) {
    if (!row.planId || row.planTotal) continue;
    const count = counts.get(row.planId) ?? { done: 0, total: 0 };
    count.total++;
    if (row.state === "done") count.done++;
    counts.set(row.planId, count);
  }
  for (const row of assigned) {
    const count = row.planId && counts.get(row.planId);
    if (count) {
      row.planDone = count.done;
      row.planTotal = count.total;
    }
  }
  const hasTask = (id: string, seen = new Set<string>()): boolean => {
    if (seen.has(id)) return false;
    seen.add(id);
    const r = rows.get(id);
    if (!r) return false;
    if (r.sessionId) return true;
    return r.parentId ? hasTask(r.parentId, seen) : false;
  };
  for (const [id, r] of rows) if (!r.sessionId && !hasTask(id)) rows.delete(id);
  const open = [...rows.values()].filter((r) => isOpen(r.state));
  const openIds = new Set(open.map((r) => r.id));
  const kids = new Map<string, TaskRow[]>();
  for (const r of open) {
    const p = r.parentId && openIds.has(r.parentId) ? r.parentId : "";
    kids.set(p, [...(kids.get(p) || []), r]);
  }
  function byTime(a: TaskRow, b: TaskRow) {
    if (!a.createdAt) return 1;
    if (!b.createdAt) return -1;
    if (a.createdAt < b.createdAt) return -1;
    if (a.createdAt > b.createdAt) return 1;
    return 0;
  }
  const ordered: TaskRow[] = [];
  const walk = (p: string, depth: number) => {
    for (const r of (kids.get(p) || []).sort(byTime)) {
      if (ordered.includes(r)) continue;
      ordered.push({ ...r, depth });
      walk(r.id, depth + 1);
    }
  };
  walk("", 0);
  const ended = [...rows.values()]
    .filter((r) => !isOpen(r.state))
    .sort((a, b) => (b.endedAt || "").localeCompare(a.endedAt || ""));
  const needsCare = (row: TaskRow) =>
    row.state === "fail" && !!row.sessionId && !index.get(row.sessionId)?.archived;
  return {
    open: ordered,
    failed: ended.filter(needsCare),
    left: ended.filter((row) => isLeft(row.state)),
    done: ended.filter((row) => !needsCare(row) && !isLeft(row.state)),
  };
}

function trailMark(state: TaskState) {
  switch (state) {
    case "done":
      return " ✓";
    case "warn":
      return " !";
    case "fail":
      return " ✕";
    default:
      return isOpen(state) && state !== "wait" ? " ◐" : "";
  }
}

function trailLabel(t: Text, row: TaskRow) {
  const stage = row.isDesignReview ? t("Review", "점검") : row.stage || row.title;
  return `${stage}${trailMark(row.state)}`;
}

export function trail(row: TaskRow, all: TaskRow[], t: Text): string {
  const byId = new Map(all.map((r) => [r.id, r]));
  const chain: TaskRow[] = [];
  for (
    let r: TaskRow | undefined = row, n = 0;
    r && n < 12;
    r = r.parentId ? byId.get(r.parentId) : undefined, n++
  )
    chain.unshift(r);
  let child = all.find((x) => x.parentId === row.id);
  for (let n = 0; child && n < 12; n++) {
    chain.push(child);
    const parent = child.id;
    child = all.find((x) => x.parentId === parent);
  }
  if (chain.length < 2) return "";
  return chain.map((link) => trailLabel(t, link)).join(" → ");
}

export type DayBucket = "today" | "yesterday" | "week" | "earlier";
export function dayBucket(at: string | undefined, now = new Date()): DayBucket {
  const t = at ? new Date(at) : null;
  if (!t || Number.isNaN(+t)) return "earlier";
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (+t >= start) return "today";
  if (+t >= start - 86400000) return "yesterday";
  if (+t >= start - 6 * 86400000) return "week";
  return "earlier";
}
export function dayBucketLabel(t: Text, bucket: DayBucket): string {
  switch (bucket) {
    case "today":
      return t("Today", "오늘");
    case "yesterday":
      return t("Yesterday", "어제");
    case "week":
      return t("This week", "이번 주");
    default:
      return t("Earlier", "이전");
  }
}

export function featureWaiting(s: Pick<Session, "waitingForFeature">, t: Text) {
  const wait = s.waitingForFeature;
  if (!wait) return "";
  const title = wait.title;
  if (wait.awaitingApproval)
    return t(
      "Waiting for {title} (needs approval) to finish",
      "앞 작업({title}, 확인 대기)이 끝나기를 기다리는 중",
      { title },
    );
  return t(
    "Starts in the same folder once {title} finishes",
    "{title} 끝나면 같은 폴더에서 이어서 시작",
    { title },
  );
}
export function leftLine(s: Pick<Session, "leftover" | "settled" | "status">, t: Text): string {
  if (s.status !== "completed") return "";
  const left = s.leftover;
  if (left && isLeft(left.kind as TaskState)) {
    if (left.kind === "unreported")
      return t("It ended without a report", "결과 보고 없이 끝났어요");
    const first = left.items[0] || "";
    const more = left.count - 1;
    if (left.kind === "unchecked")
      return more > 0
        ? t(
            "{count} not checked · {first} and {more} more",
            "확인 안 된 것 {count}개 · {first} 외 {more}개",
            { count: left.count, first, more },
          )
        : t("1 not checked · {first}", "확인 안 된 것 1개 · {first}", { first });
    return more > 0
      ? t("{count} left · {first} and {more} more", "남은 일 {count}개 · {first} 외 {more}개", {
          count: left.count,
          first,
          more,
        })
      : t("1 left · {first}", "남은 일 1개 · {first}", { first });
  }
  const settled = s.settled;
  if (!settled) return "";
  const kind = stateLabel(t, settled.kind as TaskState);
  return settled.byBot
    ? t("{kind} · dropped in chat · {note}", "{kind} · 대화에서 그만둠 · {note}", {
        kind,
        note: settled.note,
      })
    : t("{kind} · dropped by me", "{kind} · 내가 그만둠", { kind });
}
export function nowLine(s: Session, t: Text): string {
  if (s.waitingForFeature) return featureWaiting(s, t);
  const left = leftLine(s, t);
  if (left) return left;
  const ask = s.approvals?.[0];
  if (ask?.kind === "loginCode") return t("Waiting for input", "입력 기다림");
  if (ask)
    return t("Review requested: {title}", "확인 요청: {title}", {
      title: ask.title || t("Approval needed", "승인이 필요해요"),
    });
  if (s.status === "failed")
    return s.error?.split("\n")[0]?.slice(0, 120) || t("It failed.", "실패했어요.");
  if (s.status === "completed")
    return t("Done. The bot reports the result.", "끝났어요. 결과는 봇이 보고해요.");
  if (s.status === "sleeping")
    return t("Continues when the work it waits for ends", "기다리던 일이 끝나면 이어서 해요");
  if (s.status === "queued" || s.followUps?.length)
    return t("Waiting for its turn", "차례를 기다리는 중");
  const last = s.activities?.at(-1);
  if (!last) return t("Starting…", "시작하는 중");
  return activityText(t, last.text, last.detail);
}

export function planGroups<T>(rows: T[], key: (row: T) => string | undefined) {
  const groups: [T, ...T[]][] = [];
  const seen = new Map<string, T[]>();
  for (const row of rows) {
    const id = key(row);
    const group = id && seen.get(id);
    if (group) {
      group.push(row);
      continue;
    }
    const next: [T, ...T[]] = [row];
    groups.push(next);
    if (id) seen.set(id, next);
  }
  return groups;
}
