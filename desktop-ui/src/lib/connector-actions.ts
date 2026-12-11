import { z } from "zod";
import type { StatusTone } from "../components/ui/status-badge";
import type { Bundle } from "../features/artifacts/author";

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
};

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
