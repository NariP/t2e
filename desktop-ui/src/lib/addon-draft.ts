import { z } from "zod";
import type { Bundle, FlowCondition, FlowStep, Kind, Manifest } from "../features/artifacts/author";

export const addonDraftSchema = z.strictObject({ id: z.string().min(1).max(100) });
export function addonDraftId(source: string): string | null {
  if (source.length > 1000) return null;
  try {
    return addonDraftSchema.parse(JSON.parse(source)).id;
  } catch {
    return null;
  }
}

export type AddonDraftReview = {
  id: string;
  bundle: Bundle;
  kind: Exclude<Kind, "connector">;
  state: "draft" | "saved" | "discarded";
  context: { organization: string; project: string | null };
  base?: { artifactId: string; revision: number; name: string };
  previous?: Bundle;
  artifactId?: string;
};

export const KIND_NAMES: Record<AddonDraftReview["kind"], string> = {
  addon: "애드온",
  workflow: "워크플로",
  script: "스크립트",
};

export type DraftRow = { label: string; value: string; code?: string };

const OPS: Record<string, string> = {
  eq: "=",
  not: "≠",
  gt: ">",
  lt: "<",
  contains: "에 들어 있음:",
  empty: "비었음",
};
const operand = (value: unknown) =>
  typeof value === "string"
    ? value.replace(/\{\{(?:inputs|steps|loop)\.([^{}]+)\}\}/gu, "$1")
    : JSON.stringify(value);
export const conditionText = ({ left, op, right }: FlowCondition) =>
  [operand(left), OPS[op] ?? op, right === undefined ? "" : operand(right)].join(" ").trim();

export function stepText(step: FlowStep): string {
  if (step.if) return `${conditionText(step.if)} 이면`;
  if (step.repeat)
    return `${conditionText(step.repeat.while)} 동안 반복 (최대 ${step.repeat.max}번)`;
  if (step.ask) return `물어보기: ${step.ask}`;
  if (step.code) return step.code.file ?? `코드 (${step.code.language ?? "node"})`;
  return step.do ?? "확인";
}

export const flowSteps = (steps: Manifest["steps"]) =>
  (steps ?? []).filter((step): step is FlowStep => typeof step !== "string");

function flowRows(steps: (string | FlowStep)[], prefix: string): DraftRow[] {
  return steps.flatMap((step, index) => {
    if (typeof step === "string") return [];
    const label = `${prefix}${index + 1}`;
    const row: DraftRow = {
      label: `${label}단계`,
      value: `${step.id} · ${stepText(step)}`,
      ...(step.code?.source && { code: step.code.source }),
    };
    return [
      row,
      ...flowRows(step.then ?? step.steps ?? [], `${label}-`),
      ...flowRows(step.else ?? [], `${label}-아니면-`),
    ];
  });
}
const placements = { button: "버튼", menu: "메뉴" };
export function draftRows({ manifest, files }: Bundle): DraftRow[] {
  const rows: DraftRow[] = [];
  for (const panel of manifest.panels ?? []) rows.push({ label: "화면", value: panel.title });
  for (const header of manifest.headers ?? [])
    rows.push({
      label: "헤더",
      value: `${header.title} (${placements[header.placement ?? "button"]})`,
    });
  for (const entry of manifest.scripts ?? []) {
    const doc = files[entry];
    rows.push({ label: "동작", value: doc?.type === "steps" ? doc.steps.join(" → ") : entry });
  }
  (manifest.steps ?? []).forEach((step, index) => {
    if (typeof step === "string") rows.push({ label: `${index + 1}단계`, value: step });
  });
  rows.push(...flowRows(manifest.steps ?? [], ""));
  if (manifest.calls?.length)
    rows.push({ label: "커넥터 동작", value: manifest.calls.map((c) => c.action).join(", ") });
  return rows;
}

const FIELDS: [keyof Manifest, string][] = [
  ["name", "이름"],
  ["version", "버전"],
  ["panels", "화면"],
  ["headers", "헤더"],
  ["scripts", "동작"],
  ["steps", "단계"],
  ["calls", "커넥터 동작"],
];
const text = (value: unknown) => (typeof value === "string" ? value : "");
export function draftChanges(previous: Bundle, next: Bundle): string[] {
  const changes: string[] = [];
  for (const [key, label] of FIELDS) {
    const before = previous.manifest[key];
    const after = next.manifest[key];
    if (JSON.stringify(before ?? null) === JSON.stringify(after ?? null)) continue;
    changes.push(
      key === "name" || key === "version"
        ? `${label}: ${text(before)} → ${text(after)}`
        : `${label} 변경`,
    );
  }
  const paths = new Set([...Object.keys(previous.files), ...Object.keys(next.files)]);
  for (const path of [...paths].sort()) {
    const before = previous.files[path];
    const after = next.files[path];
    if (JSON.stringify(before ?? null) === JSON.stringify(after ?? null)) continue;
    changes.push(`${path} ${before ? (after ? "수정" : "삭제") : "추가"}`);
  }
  return changes;
}
