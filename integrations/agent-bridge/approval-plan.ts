import type { ApprovalPresentation, PlanStep } from "./approval-shape.ts";
import { stepSummary } from "./approval-presentation.ts";
import { classifyAppTool, classifyFileWrite, shellRisk } from "./risk.ts";
import { type PlannedStep, plannedKey, runApprovals } from "./run-grants.ts";
import type { Ask, RunConfig } from "./types.ts";

const MAX_STEPS = 30;
const MAX_TEXT = 200;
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

function short(value: unknown, field: string, required: boolean) {
  const clean = text(value);
  if (required && !clean) throw Error(`${field}이 필요해요.`);
  if (clean.length > MAX_TEXT) throw Error(`${field}은 ${MAX_TEXT}자까지예요.`);
  return clean;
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

export function planPresentation(raw: unknown, context: { cwd?: string }) {
  const input = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const summary = short(input.summary, "작업 요약", true);
  const rows = Array.isArray(input.steps) ? input.steps : [];
  if (!rows.length || rows.length > MAX_STEPS) throw Error(`단계는 1~${MAX_STEPS}개여야 해요.`);
  const keys: string[] = [];
  const steps: PlanStep[] = rows.map((row, index) => {
    const item = (row && typeof row === "object" ? row : {}) as Record<string, unknown>;
    const step: PlannedStep = {
      tool: short(item.tool, `${index + 1}번 단계의 도구`, true),
      action: short(item.action, `${index + 1}번 단계의 동작`, false),
      target: short(item.target, `${index + 1}번 단계의 대상`, false),
      command: text(item.command).slice(0, 2000),
    };
    const key = plannedKey(step, context.cwd);
    if (!key) throw Error(`${index + 1}번 단계에 대상이나 명령이 필요해요.`);
    keys.push(key);
    const warning = caution(step, context.cwd);
    const target = stepSummary(step.command || [step.tool, step.action, step.target].filter(Boolean).join(" "));
    return {
      summary: stepSummary(short(item.summary, `${index + 1}번 단계의 요약`, true)),
      target,
      ...(warning ? { caution: `주의: ${warning}` } : {}),
    };
  });
  const cautions = steps.filter((s) => s.caution).length;
  const presentation: ApprovalPresentation = {
    title: "작업 계획 승인",
    reason:
      "계획한 단계를 한 번에 승인해요. 이 실행 동안 계획과 같은 단계는 다시 묻지 않고, 계획 밖 단계는 따로 물어요.",
    description: stepSummary(summary),
    targets: [
      { label: "단계", value: `${steps.length}개` },
      ...(cautions ? [{ label: "주의 단계", value: `${cautions}개` }] : []),
    ],
    blocks: [],
    steps,
    expanded: false,
  };
  return { presentation, keys };
}

export async function proposePlan(raw: unknown, config: RunConfig, ask: Ask) {
  if (config.readOnly || config.botChat)
    return { error: "읽기 전용이나 봇 대화에서는 작업 계획을 승인받을 수 없어요." };
  let plan: ReturnType<typeof planPresentation>;
  try {
    plan = planPresentation(raw, { cwd: config.cwd });
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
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
