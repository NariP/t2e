import { terms } from "./recognition.ts";
import type { ApprovalPresentation, PlanStep } from "./approval-shape.ts";
import { stepSummary } from "./approval-presentation.ts";
import { classifyAppTool, classifyFileWrite, shellRisk } from "./risk.ts";
import { type PlannedStep, plannedKey, runApprovals } from "./run-grants.ts";
import type { Ask, RunConfig } from "./types.ts";
import { text as t } from "./language.ts";

const MAX_STEPS = 30;
const MAX_TEXT = 200;
const MAX_OPTIONS = 5;
const UNGROUNDED_NUMBER_RE = new RegExp(String.raw`\b\d+(?:\.\d+)?\s*(?:${terms("estimate_units")})(?![\w-])|(?:${terms("estimate_prefixes")})\s*\d+`, "iu");
const UNGROUNDED_WORD_RE = new RegExp(String.raw`(?:${terms("estimate_words")})`, "iu");
function outward(tool: string): string | undefined {
  switch (tool) {
    case "send_session":
      return t("Sends to another chat.", "다른 대화로 보내요");
    case "inbox_reply":
      return t("Sends a reply to a notification.", "알림에 답장을 보내요");
    case "connector":
      return t("Sends to a connected service.", "연결된 서비스로 보내요");
    case "git":
      return t("Changes or pushes a repository.", "저장소를 바꾸거나 보내요");
    case "deployments":
      return t("Changes a deployment or the production environment.", "배포나 운영 환경을 바꿔요");
    case "bot_run":
      return t("Assigns a task to a bot.", "봇에게 일을 맡겨요");
    case "generate":
      return t("Starts a paid generation.", "유료 생성이에요");
    default:
      return undefined;
  }
}
const fileTools = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit", "fileChange"]);

const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");

function codedError(message: string, code: string): Error & { code: string } {
  return Object.assign(new Error(message), { code });
}

function short(value: unknown, field: string, required: boolean) {
  const clean = text(value);
  if (required && !clean) throw Error(`${field} is required.`);
  if (clean.length > MAX_TEXT) throw Error(`${field} must be at most ${MAX_TEXT} characters.`);
  return clean;
}

function cleanOptions(raw: unknown): string[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > MAX_OPTIONS || raw.some((item) => typeof item !== "string")) {
    throw Error(`options must be a list of at most ${MAX_OPTIONS} strings.`);
  }
  const items = raw.map((item) => short(item, "Each option", true));
  if (items.length === 1) throw Error("When you give options, list at least 2 to compare.");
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
  const sends = outward(step.tool);
  if (sends) return sends;
  const risk = classifyAppTool(step.tool, { action: step.action, url: step.target });
  return risk.risk === "high" ? risk.reason : "";
}

type StepKind = "probe" | "step" | "fallback";
function labelled(kind: StepKind, summary: string) {
  if (kind === "probe") return t("[Check first] {summary}", "[사전 확인] {summary}", { summary });
  if (kind === "fallback") return t("[Fallback] {summary}", "[대체 경로] {summary}", { summary });
  return summary;
}
function parseStep(row: unknown, kind: StepKind, indexLabel: string, cwd?: string) {
  const item = (row && typeof row === "object" ? row : {}) as Record<string, unknown>;
  const step: PlannedStep = {
    tool: short(item.tool, `${indexLabel}.tool`, true),
    action: short(item.action, `${indexLabel}.action`, false),
    target: short(item.target, `${indexLabel}.target`, false),
    command: text(item.command).slice(0, 2000),
  };
  const key = plannedKey(step, cwd);
  if (!key) throw Error(`${indexLabel} needs a target or a command.`);
  const warning = caution(step, cwd);
  const target = stepSummary(step.command || [step.tool, step.action, step.target].filter(Boolean).join(" "));
  const summaryText = short(item.summary, `${indexLabel}.summary`, true);
  return {
    key,
    planStep: {
      summary: stepSummary(labelled(kind, summaryText)),
      target,
      ...(warning ? { caution: t("Caution: {warning}", "주의: {warning}", { warning }) } : {}),
    } satisfies PlanStep,
  };
}

export function planPresentation(raw: unknown, context: { cwd?: string; evidenceObserved?: boolean }) {
  const input = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const summary = short(input.summary, "summary", true);
  const options = cleanOptions(input.options);
  const chosen = short(input.chosen, "chosen", false);
  const reasonText = short(input.reason, "reason", false);
  const evidenceBasis = short(input.evidenceBasis, "evidenceBasis", false);
  if ((options.length > 0 || chosen) && !reasonText) {
    throw Error("Give reason when you compare or choose an approach.");
  }
  const comparisonText = [reasonText, ...options].filter(Boolean).join(" ");
  if ((options.length > 0 || chosen) && UNGROUNDED_NUMBER_RE.test(comparisonText)) {
    const missingSource = !evidenceBasis || context.evidenceObserved === false || UNGROUNDED_WORD_RE.test(comparisonText);
    if (missingSource) {
      throw codedError(
        "Do not compare approaches with estimated times or numbers that have no source. Check with run_evidence or a lookup tool first and put the source in evidenceBasis, or give only verified structural differences as the reason.",
        "ungrounded_estimate",
      );
    }
  }
  const rows = Array.isArray(input.steps) ? input.steps : [];
  const fallbackRows = Array.isArray(input.fallback) ? input.fallback : [];
  const totalSteps = rows.length + (input.probe ? 1 : 0) + fallbackRows.length;
  if (!rows.length || totalSteps > MAX_STEPS) throw Error(`steps must hold 1 to ${MAX_STEPS} steps in total.`);
  const keys: string[] = [];
  const steps: PlanStep[] = [];
  if (input.probe && typeof input.probe === "object") {
    const parsed = parseStep(input.probe, "probe", "probe", context.cwd);
    keys.push(parsed.key);
    steps.push(parsed.planStep);
  }
  rows.forEach((row, index) => {
    const parsed = parseStep(row, "step", `steps[${index}]`, context.cwd);
    keys.push(parsed.key);
    steps.push(parsed.planStep);
  });
  fallbackRows.forEach((row, index) => {
    const parsed = parseStep(row, "fallback", `fallback[${index}]`, context.cwd);
    keys.push(parsed.key);
    steps.push(parsed.planStep);
  });
  const cautions = steps.filter((s) => s.caution).length;
  const targets = [
    { label: t("Steps", "단계"), value: t("{count}", "{count}개", { count: steps.length }) },
    ...(chosen ? [{ label: t("Approach", "방법"), value: chosen }] : []),
    ...(evidenceBasis ? [{ label: t("Basis", "판단 근거"), value: evidenceBasis }] : []),
    ...(cautions ? [{ label: t("Steps to watch", "주의 단계"), value: t("{count}", "{count}개", { count: cautions }) }] : []),
  ];
  const blocks: ApprovalPresentation["blocks"] = options.length
    ? [{ kind: "message", label: t("Options compared", "비교한 후보"), body: options.map((opt, idx) => `${idx + 1}. ${opt}`).join("\n") }]
    : [];
  const presentation: ApprovalPresentation = {
    title: t("Approve the task plan", "작업 계획 승인"),
    reason: reasonText
      ? t(
          "{reason} · Steps that match the plan are not asked again during this run. Steps outside the plan are asked separately.",
          "{reason} · 이 실행 동안 계획과 같은 단계는 다시 묻지 않고, 계획 밖 단계는 따로 물어요.",
          { reason: reasonText },
        )
      : t(
          "Approve the planned steps at once. Steps that match the plan are not asked again during this run. Steps outside the plan are asked separately.",
          "계획한 단계를 한 번에 승인해요. 이 실행 동안 계획과 같은 단계는 다시 묻지 않고, 계획 밖 단계는 따로 물어요.",
        ),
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
    return { error: "A read-only chat or a bot chat cannot ask for plan approval." };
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
    return { approved: true, note: "Full access mode is on. Proceed without asking." };
  const reply = await runApprovals.approvePlan(ask, plan);
  if (!reply.allow) return { error: "The user denied the plan. Ask for each planned step separately or stop." };
  return {
    approved: true,
    steps: plan.keys.length,
    note: "Steps that match the plan are not asked again during this run. Steps outside the plan are asked separately.",
  };
}
