import type { ApprovalPresentation, PlanStep } from "./approval-shape.ts";
import { stepSummary } from "./approval-presentation.ts";
import { classifyAppTool, classifyFileWrite, shellRisk } from "./risk.ts";
import { type PlannedStep, plannedKey, runApprovals } from "./run-grants.ts";
import type { Ask, RunConfig } from "./types.ts";

const MAX_STEPS = 30;
const MAX_TEXT = 200;
const MAX_OPTIONS = 5;
const UNGROUNDED_NUMBER_RE = /\b\d+(?:\.\d+)?\s*(?:ms|초|분|시간|s|sec|seconds?|mins?|minutes?|배|x|%)(?![\w-])|(?:예상|약|대략|추측|짐작|approx|estimated|guess|~)\s*\d+/iu;
const UNGROUNDED_WORD_RE = /(?:예상|추측|짐작|guess|estimated)/iu;
const outward: Record<string, string> = {
  send_session: "다른 대화로 보내요",
  inbox_reply: "알림에 답장을 보내요",
  connector: "연결된 서비스로 보내요",
  git: "저장소를 바꾸거나 보내요",
  deployments: "배포나 운영 환경을 바꿔요",
  bot_run: "봇에게 일을 맡겨요",
  generate: "유료 생성이에요",
};
const fileTools = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit", "fileChange"]);

const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");

function codedError(message: string, code: string): Error & { code: string } {
  return Object.assign(new Error(message), { code });
}

function short(value: unknown, field: string, required: boolean) {
  const clean = text(value);
  if (required && !clean) throw Error(`${field}이 필요해요.`);
  if (clean.length > MAX_TEXT) throw Error(`${field}은 ${MAX_TEXT}자까지예요.`);
  return clean;
}

function cleanOptions(raw: unknown): string[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > MAX_OPTIONS || raw.some((item) => typeof item !== "string")) {
    throw Error(`options는 최대 ${MAX_OPTIONS}개의 문자열 목록이어야 해요.`);
  }
  const items = raw.map((item) => short(item, "비교 후보", true));
  if (items.length === 1) throw Error("options를 적을 때는 후보 2개 이상을 적어 비교하세요.");
  return items;
}

function caution(step: PlannedStep, cwd?: string) {
  if (step.command) {
    const risk = shellRisk(step.command, cwd);
    return risk.risk === "high" ? risk.reason : "";
  }
  if (fileTools.has(step.tool)) {
    const risk = classifyFileWrite(step.target, cwd);
    return risk.risk === "high" ? risk.reason : "";
  }
  if (Object.hasOwn(outward, step.tool)) return outward[step.tool];
  const risk = classifyAppTool(step.tool, { action: step.action, url: step.target });
  return risk.risk === "high" ? risk.reason : "";
}

function parseStep(row: unknown, labelPrefix: string, indexLabel: string, cwd?: string) {
  const item = (row && typeof row === "object" ? row : {}) as Record<string, unknown>;
  const step: PlannedStep = {
    tool: short(item.tool, `${indexLabel}의 도구`, true),
    action: short(item.action, `${indexLabel}의 동작`, false),
    target: short(item.target, `${indexLabel}의 대상`, false),
    command: text(item.command).slice(0, 2000),
  };
  const key = plannedKey(step, cwd);
  if (!key) throw Error(`${indexLabel}에 대상이나 명령이 필요해요.`);
  const warning = caution(step, cwd);
  const target = stepSummary(step.command || [step.tool, step.action, step.target].filter(Boolean).join(" "));
  const summaryText = short(item.summary, `${indexLabel}의 요약`, true);
  return {
    key,
    planStep: {
      summary: stepSummary(labelPrefix ? `${labelPrefix} ${summaryText}` : summaryText),
      target,
      ...(warning ? { caution: `주의: ${warning}` } : {}),
    } satisfies PlanStep,
  };
}

export function planPresentation(raw: unknown, context: { cwd?: string; evidenceObserved?: boolean }) {
  const input = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const summary = short(input.summary, "작업 요약", true);
  const options = cleanOptions(input.options);
  const chosen = short(input.chosen, "고른 방법", false);
  const reasonText = short(input.reason, "선택 이유", false);
  const evidenceBasis = short(input.evidenceBasis, "판단 근거", false);
  if ((options.length > 0 || chosen) && !reasonText) {
    throw Error("방법을 비교하거나 고를 때는 reason이 필요해요.");
  }
  const comparisonText = [reasonText, ...options].filter(Boolean).join(" ");
  if ((options.length > 0 || chosen) && UNGROUNDED_NUMBER_RE.test(comparisonText)) {
    const missingSource = !evidenceBasis || context.evidenceObserved === false || UNGROUNDED_WORD_RE.test(comparisonText);
    if (missingSource) {
      throw codedError(
        "근거 없는 예상 시간·수치로 방법을 비교할 수 없어요. 먼저 run_evidence나 조회 도구로 확인한 뒤 출처를 evidenceBasis에 적거나, 확인된 구조적 차이로만 이유를 적으세요.",
        "ungrounded_estimate",
      );
    }
  }
  const rows = Array.isArray(input.steps) ? input.steps : [];
  const fallbackRows = Array.isArray(input.fallback) ? input.fallback : [];
  const totalSteps = rows.length + (input.probe ? 1 : 0) + fallbackRows.length;
  if (!rows.length || totalSteps > MAX_STEPS) throw Error(`단계는 1~${MAX_STEPS}개여야 해요.`);
  const keys: string[] = [];
  const steps: PlanStep[] = [];
  if (input.probe && typeof input.probe === "object") {
    const parsed = parseStep(input.probe, "[사전 확인]", "사전 확인 단계", context.cwd);
    keys.push(parsed.key);
    steps.push(parsed.planStep);
  }
  rows.forEach((row, index) => {
    const parsed = parseStep(row, "", `${index + 1}번 단계`, context.cwd);
    keys.push(parsed.key);
    steps.push(parsed.planStep);
  });
  fallbackRows.forEach((row, index) => {
    const parsed = parseStep(row, "[대체 경로]", `대체 ${index + 1}번 단계`, context.cwd);
    keys.push(parsed.key);
    steps.push(parsed.planStep);
  });
  const cautions = steps.filter((s) => s.caution).length;
  const targets = [
    { label: "단계", value: `${steps.length}개` },
    ...(chosen ? [{ label: "방법", value: chosen }] : []),
    ...(evidenceBasis ? [{ label: "판단 근거", value: evidenceBasis }] : []),
    ...(cautions ? [{ label: "주의 단계", value: `${cautions}개` }] : []),
  ];
  const blocks: ApprovalPresentation["blocks"] = options.length
    ? [{ kind: "message", label: "비교한 후보", body: options.map((opt, idx) => `${idx + 1}. ${opt}`).join("\n") }]
    : [];
  const presentation: ApprovalPresentation = {
    title: "작업 계획 승인",
    reason: reasonText
      ? `${reasonText} · 이 실행 동안 계획과 같은 단계는 다시 묻지 않고, 계획 밖 단계는 따로 물어요.`
      : "계획한 단계를 한 번에 승인해요. 이 실행 동안 계획과 같은 단계는 다시 묻지 않고, 계획 밖 단계는 따로 물어요.",
    description: stepSummary(summary),
    targets,
    blocks,
    steps,
    expanded: false,
  };
  return { presentation, keys };
}

export async function proposePlan(raw: unknown, config: RunConfig, ask: Ask, options: { evidenceObserved?: boolean } = {}) {
  if (config.readOnly || config.botChat)
    return { error: "읽기 전용이나 봇 대화에서는 작업 계획을 승인받을 수 없어요." };
  let plan: ReturnType<typeof planPresentation>;
  try {
    plan = planPresentation(raw, { cwd: config.cwd, evidenceObserved: options.evidenceObserved });
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error && typeof (error as { code?: unknown }).code === "string"
      ? (error as { code: string }).code
      : undefined;
    return { error: error instanceof Error ? error.message : String(error), ...(code ? { code } : {}) };
  }
  if (config.permissionMode === "bypass")
    return { approved: true, note: "전체 허용 모드라 묻지 않고 진행해요." };
  const reply = await runApprovals.approvePlan(ask, plan);
  if (!reply.allow) return { error: "사용자가 작업 계획을 거절했어요. 계획한 단계는 따로 묻거나 멈추세요." };
  return {
    approved: true,
    steps: plan.keys.length,
    note: "계획과 같은 단계는 이 실행 동안 묻지 않아요. 계획 밖 단계는 따로 물어요.",
  };
}
