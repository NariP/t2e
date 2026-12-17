import { optionalSync } from "./error-text.ts";
import { tierLabel } from "./model-tiers.ts";
import type { Plan } from "./plan-view";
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
  | "done";
export const stateLabel: Record<TaskState, string> = {
  warn: "확인 필요",
  analyze: "분석 중",
  review: "점검 중",
  run: "진행 중",
  fix: "수정 중",
  wait: "대기",
  fail: "실패",
  stopped: "멈춤",
  done: "완료",
};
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
};
const OPEN: TaskState[] = ["warn", "analyze", "review", "run", "fix", "wait"];
export const isOpen = (s: TaskState) => OPEN.includes(s);
export const isFreshFailure = (row: TaskRow, now = Date.now()) =>
  row.state === "fail" && now - Date.parse(row.endedAt || "") < 86400000;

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
  id: string;
  title: string;
  stage: string;
  state: TaskState;
  sessionId?: string;
  projectId?: string;
  parentId?: string;
  depth: number;
  createdAt?: string;
  endedAt?: string;
  now: string;
  tier?: string;
};

export function stateOf(s: Session, info?: Info): TaskState {
  const gate = info?.gate?.state;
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
  return s.status === "completed" ? "done" : "stopped";
}

const HEAD =
  /^(저장소|범위|근거|배경|주의|참고|목표|맥락|조건|규칙|tier|모델)\s*(\([^)]*\))?\s*[:：]/;
const LEAD =
  /^(사용자\s*(지시|제보|요구|지적|요청|말|승인)|요청|지시|할 일)\s*(\([^)]*\))?\s*[:：]\s*/;
const BARE = /^(사용자\s*(지시|제보|요구|지적|요청|말|승인)|요청|지시)\s*(\([^)]*\))?$/;

function isProhibitionClause(line: string): boolean {
  const isShortLimit =
    line.length <= 14 && /(만|만 한다|만 해( 줘)?|금지|하지 마|않는다|말 것|말고)\.?$/.test(line);
  const isExplicitProhibition = /(금지|하지 마|않는다|말 것)\.?$/.test(line);
  return isShortLimit || isExplicitProhibition;
}

export function promptTitle(text: string): string {
  for (const raw of text.split(/\n+|(?<=[.!?。])\s+/)) {
    let line = raw.trim();
    if (!line || HEAD.test(line)) continue;
    const bracket = /^\[([^\]]*)\]?\s*(.*)$/.exec(line);
    if (bracket) {
      const inside = (bracket[1] ?? "").split(" — ")[0] ?? "";
      line = /(만|금지)$/.test(inside.split(/[,，]/)[0]?.trim() || "")
        ? (bracket[2] ?? "")
        : inside;
    }
    line = line
      .replace(LEAD, "")
      .replace(/~\/[^\s,.)]+(\([^)]*\))?/g, "")
      .replace(/(^|\s)[\w.-]+(\/[\w.-]+)+/g, "$1")
      .replace(/\(\s*\)/g, "")
      .replace(/^["'“‘「]+|["'”’」]+$/g, "");
    line = line
      .replace(/^(구현|설계|점검|분석|리뷰)\s*[:：]\s*/, "")
      .replace(/^\S{0,12}?(\([^)]*\))?대로\s+/, "");
    line = line
      .replace(/\s*(묻지 말고|끝까지|코드 수정 금지|읽기 전용)\s*/g, " ")
      .replace(/^[\s,.:·\-—]+|[\s,.:·\-—]+$/g, "")
      .replace(/\s+/g, " ");
    if (isProhibitionClause(line)) continue;
    if (line.length >= 4) return line;
  }
  return "";
}
const firstPrompt = (s: Session, prompt?: string) =>
  prompt || s.messages?.find((m) => m.role === "user" && !m.internal)?.text || "";
export function rowTitle(s: Session, prompt?: string): string {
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
  return fromTitleClean || fromTitle;
}

export function taskRows(bot: BotLike, sessions: Session[]): { open: TaskRow[]; done: TaskRow[] } {
  const index = new Map(sessions.map((s) => [s.id, s]));
  const info = bot.taskInfo || {};
  const rows = new Map<string, TaskRow>();
  for (const sid of bot.sessionIds || []) {
    const s = index.get(sid);
    const i = info[sid];
    if (!s || !i) continue;
    const state = stateOf(s, i);
    rows.set(sid, {
      id: sid,
      title: rowTitle(s, i.prompt),
      stage: tierLabel(i.tier) || "",
      state,
      sessionId: sid,
      projectId: s.projectId,
      parentId: i.parent && info[i.parent] ? i.parent : undefined,
      depth: 0,
      createdAt: i.createdAt,
      endedAt: isOpen(state) ? undefined : s.updatedAt,
      now: nowLine(s),
      tier: i.tier,
    });
  }
  for (const r of rows.values())
    if (r.tier === "review" && r.parentId) {
      const p = rows.get(r.parentId);
      if (p) {
        r.title = p.title;
        r.stage = "설계 점검";
      }
    }
  for (const plan of bot.plans || []) {
    const idOf = (stepId: string) => {
      const st = plan.steps.find((x) => x.id === stepId);
      return st?.sessionId && rows.has(st.sessionId) ? st.sessionId : `plan:${plan.id}:${stepId}`;
    };
    for (const st of plan.steps) {
      const id = idOf(st.id);
      const existing = rows.get(id);
      if (existing) {
        existing.title = st.title;
        if (st.after[0] && !existing.parentId) existing.parentId = idOf(st.after[0]);
        continue;
      }
      const after = st.after.map((a) => plan.steps.find((x) => x.id === a)?.title || a);
      rows.set(id, {
        id,
        title: st.title,
        stage: after.length ? `${after.join(", ")} 끝나면 시작` : "아직 안 맡김",
        state: "wait",
        parentId: st.after[0] ? idOf(st.after[0]) : undefined,
        depth: 0,
        now: after.length
          ? `앞 task(${after.join(", ")})가 끝나면 시작해요.`
          : "아직 맡기지 않았어요.",
      });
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
  const done = [...rows.values()]
    .filter((r) => !isOpen(r.state))
    .sort((a, b) => (b.endedAt || "").localeCompare(a.endedAt || ""));
  return { open: ordered, done };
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

function trailLabel(row: TaskRow) {
  const stage = row.stage === "설계 점검" ? "점검" : row.stage || row.title;
  return `${stage}${trailMark(row.state)}`;
}

export function trail(row: TaskRow, all: TaskRow[]): string {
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
  return chain.map(trailLabel).join(" → ");
}

export function dayBucket(at: string | undefined, now = new Date()): string {
  const t = at ? new Date(at) : null;
  if (!t || Number.isNaN(+t)) return "이전";
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (+t >= start) return "오늘";
  if (+t >= start - 86400000) return "어제";
  if (+t >= start - 6 * 86400000) return "이번 주";
  return "이전";
}

const verbs: Record<string, string> = {
  Bash: "명령 실행",
  Read: "파일 읽기",
  Edit: "파일 수정",
  Write: "파일 작성",
  MultiEdit: "파일 수정",
  Grep: "코드 찾기",
  Glob: "파일 찾기",
  WebFetch: "웹 페이지 읽기",
  WebSearch: "웹 검색",
  Task: "하위 작업",
  TodoWrite: "할 일 정리",
};
export function nowLine(s: Session): string {
  const ask = s.approvals?.[0];
  if (ask?.kind === "loginCode") return "입력 기다림";
  if (ask) return `확인 요청: ${ask.title || "승인이 필요해요"}`;
  if (s.status === "failed") return s.error?.split("\n")[0]?.slice(0, 120) || "실패했어요.";
  if (s.status === "completed") return "끝났어요. 결과는 봇이 보고해요.";
  if (s.status === "sleeping") return "기다리던 일이 끝나면 이어서 해요";
  if (s.status === "queued" || s.followUps?.length) return "차례를 기다리는 중";
  const last = s.activities?.at(-1);
  if (!last) return "시작하는 중";
  const name = last.text.replace(/^T2E · /, "");
  let detail = "";
  optionalSync(() => {
    const d = JSON.parse(last.detail) as Record<string, unknown>;
    detail = String(d.description ?? d.file_path ?? d.path ?? d.pattern ?? d.query ?? d.url ?? "");
    if (d.file_path || d.path) detail = detail.split("/").pop() || detail;
  });
  const verb = last.text.startsWith("T2E · ") ? `티투이 도구 ${name}` : verbs[name] || name;
  return (detail ? `${verb} · ${detail}` : verb).slice(0, 120);
}
