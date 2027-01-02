import type { Language, Text } from "@/features/organizations/language";
import { z } from "zod";
import { addonTitle } from "../features/addons/names.ts";
import type {
  Bundle as AuthoredBundle,
  FlowCondition,
  FlowStep,
  Manifest,
} from "../features/artifacts/author";
import type { Bundle } from "./ipc.generated";

type DraftBundle = Bundle | AuthoredBundle;

export const addonDraftSchema = z.strictObject({ id: z.string().min(1).max(100) });
export function addonDraftId(source: string): string | null {
  if (source.length > 1000) return null;
  try {
    return addonDraftSchema.parse(JSON.parse(source)).id;
  } catch {
    return null;
  }
}

export function kindName(t: Text, kind: string): string | undefined {
  switch (kind) {
    case "addon":
      return t("Add-on", "애드온");
    case "workflow":
      return t("Workflow", "워크플로");
    case "script":
      return t("Script", "스크립트");
    default:
      return undefined;
  }
}

export type DraftRow = { label: string; value: string; code?: string };

const OPS: Record<string, string> = {
  eq: "=",
  not: "≠",
  gt: ">",
  lt: "<",
};
const operand = (value: unknown) =>
  typeof value === "string"
    ? value.replace(/\{\{(?:inputs|steps|loop)\.([^{}]+)\}\}/gu, "$1")
    : JSON.stringify(value);
export function conditionText({ left, op, right }: FlowCondition, t: Text) {
  const values = { left: operand(left), right: right === undefined ? "" : operand(right) };
  if (op === "contains")
    return t("{left} contains {right}", "{left} 에 들어 있음: {right}", values).trim();
  if (op === "empty") return t("{left} is empty {right}", "{left} 비었음 {right}", values).trim();
  return [values.left, OPS[op] ?? op, values.right].join(" ").trim();
}

function repeatText(t: Text, condition: string, max: number) {
  if (max === 1)
    return t("Repeat while {condition} (up to 1 time)", "{condition} 동안 반복 (최대 {max}번)", {
      condition,
      max,
    });
  return t("Repeat while {condition} (up to {max} times)", "{condition} 동안 반복 (최대 {max}번)", {
    condition,
    max,
  });
}

export function stepText(step: FlowStep, t: Text): string {
  if (step.if)
    return t("If {condition}", "{condition} 이면", { condition: conditionText(step.if, t) });
  if (step.repeat) return repeatText(t, conditionText(step.repeat.while, t), step.repeat.max);
  if (step.ask) return t("Ask: {question}", "물어보기: {question}", { question: step.ask });
  if (step.code)
    return (
      step.code.file ??
      t("Code ({language})", "코드 ({language})", { language: step.code.language ?? "node" })
    );
  return step.do ?? t("Check", "확인");
}

export const flowSteps = (steps: Manifest["steps"]) =>
  (steps ?? []).filter((step): step is FlowStep => typeof step !== "string");

const stepLabel = (t: Text, step: string) => t("Step {step}", "{step}단계", { step });
function flowRows(t: Text, steps: (string | FlowStep)[], prefix: string): DraftRow[] {
  return steps.flatMap((step, index) => {
    if (typeof step === "string") return [];
    const label = `${prefix}${index + 1}`;
    const row: DraftRow = {
      label: stepLabel(t, label),
      value: `${step.id} · ${stepText(step, t)}`,
      ...(step.code?.source && { code: step.code.source }),
    };
    return [
      row,
      ...flowRows(t, step.then ?? step.steps ?? [], `${label}-`),
      ...flowRows(t, step.else ?? [], t("{step}-else-", "{step}-아니면-", { step: label })),
    ];
  });
}
const placementLabel = (t: Text, placement: "button" | "menu") =>
  placement === "menu" ? t("Menu", "메뉴") : t("Button", "버튼");
export function draftRows(
  { manifest, files }: DraftBundle,
  t: Text,
  language: Language,
): DraftRow[] {
  const rows: DraftRow[] = [];
  for (const panel of ("panels" in manifest ? manifest.panels : []) ?? [])
    rows.push({ label: t("Screen", "화면"), value: addonTitle(panel, language) });
  for (const header of ("headers" in manifest ? manifest.headers : []) ?? [])
    rows.push({
      label: t("Header", "헤더"),
      value: `${addonTitle(header, language)} (${placementLabel(t, header.placement ?? "button")})`,
    });
  for (const entry of ("scripts" in manifest ? manifest.scripts : []) ?? []) {
    const doc = files[entry];
    rows.push({
      label: t("Action", "동작"),
      value: doc?.type === "steps" ? doc.steps.join(" → ") : entry,
    });
  }
  const steps = "steps" in manifest ? (manifest.steps ?? []) : [];
  steps.forEach((step, index) => {
    if (typeof step === "string")
      rows.push({ label: stepLabel(t, String(index + 1)), value: step });
  });
  rows.push(...flowRows(t, steps, ""));
  if ("calls" in manifest && manifest.calls?.length)
    rows.push({
      label: t("Connector actions", "커넥터 동작"),
      value: manifest.calls.map((c) => c.action).join(", "),
    });
  return rows;
}

function fields(t: Text): [keyof Manifest, string][] {
  return [
    ["name", t("Name", "이름")],
    ["names", t("Name per language", "언어별 이름")],
    ["version", t("Version", "버전")],
    ["panels", t("Screen", "화면")],
    ["headers", t("Header", "헤더")],
    ["scripts", t("Action", "동작")],
    ["steps", t("Steps", "단계")],
    ["calls", t("Connector actions", "커넥터 동작")],
  ];
}
const plainText = (value: unknown) => (typeof value === "string" ? value : "");
function fileChange(t: Text, path: string, before: unknown, after: unknown) {
  if (!before) return t("{path} added", "{path} 추가", { path });
  return after
    ? t("{path} edited", "{path} 수정", { path })
    : t("{path} deleted", "{path} 삭제", { path });
}
export function draftChanges(previous: DraftBundle, next: DraftBundle, t: Text): string[] {
  const changes: string[] = [];
  for (const [key, label] of fields(t)) {
    const before = Object.getOwnPropertyDescriptor(previous.manifest, key)?.value;
    const after = Object.getOwnPropertyDescriptor(next.manifest, key)?.value;
    if (JSON.stringify(before ?? null) === JSON.stringify(after ?? null)) continue;
    changes.push(
      key === "name" || key === "version"
        ? `${label}: ${plainText(before)} → ${plainText(after)}`
        : t("{label} changed", "{label} 변경", { label }),
    );
  }
  const paths = new Set([...Object.keys(previous.files), ...Object.keys(next.files)]);
  for (const path of [...paths].sort()) {
    const before = previous.files[path];
    const after = next.files[path];
    if (JSON.stringify(before ?? null) === JSON.stringify(after ?? null)) continue;
    changes.push(fileChange(t, path, before, after));
  }
  return changes;
}
