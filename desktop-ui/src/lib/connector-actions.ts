import { z } from "zod";
import type { StatusTone } from "../components/ui/status-badge";
import type { Bundle } from "../features/artifacts/author";
import type { EngineChoices } from "../features/creative/engine";

export type Operation = "create" | "read" | "update" | "delete";
export const OPERATIONS: Record<Operation, { label: string; tone: StatusTone }> = {
  create: { label: "생성", tone: "info" },
  read: { label: "조회", tone: "neutral" },
  update: { label: "수정", tone: "warning" },
  delete: { label: "삭제", tone: "error" },
};
export const isOperation = (value: unknown): value is Operation =>
  typeof value === "string" && Object.hasOwn(OPERATIONS, value);

export const connectorDraftSchema = z.strictObject({ id: z.string().min(1).max(100) });
export function connectorDraftId(source: string): string | null {
  if (source.length > 1000) return null;
  try {
    return connectorDraftSchema.parse(JSON.parse(source)).id;
  } catch {
    return null;
  }
}

export type DraftAccount = { id: string; name: string; service: string };
export type DraftReview = {
  id: string;
  bundle: Bundle;
  requiresAuth: boolean;
  accounts: DraftAccount[];
  state: "draft" | "registered" | "discarded";
  context: { organization: string; project: string | null };
  template?: string;
  region?: string;
  authHint?: string;
  artifactId?: string;
  origin?: string;
  engine?: EngineChoices & { workflow: boolean };
  changes?: { name: string; origin: string };
};

export function draftDetails(review: DraftReview): string[] {
  const { origin, engine, changes } = review;
  const lines = [];
  if (changes && changes.origin !== origin) lines.push(`주소 변경 ${changes.origin} → ${origin}`);
  else if (origin) lines.push(`주소 ${origin}`);
  if (changes) lines.push(`등록된 ‘${changes.name}’ 커넥터를 바꿔요.`);
  if (!engine) return lines;
  const sent = ["설명"];
  if (engine.makes.some((make) => make.references > 0)) sent.push("고른 참고 파일");
  if (engine.workflow) sent.push("저장한 워크플로");
  if (review.requiresAuth) sent.push("연결한 계정의 키");
  lines.push(`보내는 것: ${sent.join(", ")}`);
  const asks = engine.paid || !engine.ownServer;
  lines.push(
    asks
      ? "비용이 들 수 있어 만들 때마다 확인해요."
      : "내 서버이고 무료로 등록돼 확인 없이 바로 만들어요.",
  );
  if (engine.paid && engine.ownServer) lines.push("내 서버로 등록해요.");
  return lines;
}

const TAGGED = /^분류: (create|read|update|delete)$/u;
export function classifiedPrompt(
  prompt: string,
  options?: { operation?: unknown } | null,
): { title: string; details: string; operation?: Operation } {
  const lines = prompt.split("\n");
  const tagged = lines.findIndex((line, index) => index > 0 && TAGGED.test(line));
  const written = tagged > 0 ? lines[tagged]?.match(TAGGED)?.[1] : undefined;
  const operation = [options?.operation, written].find(isOperation);
  if (!operation) return { title: prompt, details: "" };
  return {
    title: lines[0] ?? "",
    details: lines.filter((_, index) => index > 0 && index !== tagged).join("\n"),
    operation,
  };
}

export function connectorSource(origin: string | null): string {
  if (!origin) return "직접 만듦";
  const [kind, ...rest] = origin.split(":");
  const where = rest.join(":");
  if (kind === "git") return `Git · ${where}`;
  if (kind === "local") return `폴더 · ${where}`;
  return where;
}
