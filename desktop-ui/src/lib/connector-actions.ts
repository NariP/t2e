import { z } from "zod";
import type { StatusTone } from "../components/ui/status-badge";
import type { ConnectorDraftReply } from "./ipc.generated";
import { currentText } from "./translation.ts";

export type Operation = "create" | "read" | "update" | "delete";
export const OPERATIONS: Record<Operation, { label: string; tone: StatusTone }> = {
  create: {
    get label() {
      const t = currentText();
      return t("Create", "생성");
    },
    tone: "info",
  },
  read: {
    get label() {
      const t = currentText();
      return t("Read", "조회");
    },
    tone: "neutral",
  },
  update: {
    get label() {
      const t = currentText();
      return t("Edit", "수정");
    },
    tone: "warning",
  },
  delete: {
    get label() {
      const t = currentText();
      return t("Delete", "삭제");
    },
    tone: "error",
  },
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

const engineSummary = z.looseObject({
  makes: z.array(z.looseObject({ references: z.number() })),
  workflow: z.boolean(),
  paid: z.boolean(),
  ownServer: z.boolean(),
});

export function draftDetails(
  review: Pick<ConnectorDraftReply, "origin" | "engine" | "changes" | "requiresAuth">,
): string[] {
  const t = currentText();
  const { origin, changes } = review;
  const { data: engine } = engineSummary.safeParse(review.engine);
  const lines = [];
  if (changes && changes.origin !== origin)
    lines.push(
      t("Address changed from {old} to {next}", "주소 변경 {old} → {next}", {
        old: changes.origin,
        next: origin,
      }),
    );
  else if (origin) lines.push(t("Address {origin}", "주소 {origin}", { origin: origin }));
  if (changes)
    lines.push(
      t("This replaces the registered connector “{name}”.", "등록된 ‘{name}’ 커넥터를 바꿔요.", {
        name: changes.name,
      }),
    );
  if (!engine) return lines;
  const sent = [t("Description", "설명")];
  if (engine.makes.some((make) => make.references > 0))
    sent.push(t("chosen reference files", "고른 참고 파일"));
  if (engine.workflow) sent.push(t("saved workflow", "저장한 워크플로"));
  if (review.requiresAuth) sent.push(t("connected account key", "연결한 계정의 키"));
  lines.push(t("Sent: {items}", "보내는 것: {items}", { items: sent.join(", ") }));
  const asks = engine.paid || !engine.ownServer;
  lines.push(
    asks
      ? t(
          "You confirm each time because generation may cost money.",
          "비용이 들 수 있어 만들 때마다 확인해요.",
        )
      : t(
          "Generation starts without confirmation because this is your own server and it is registered as free.",
          "내 서버이고 무료로 등록돼 확인 없이 바로 만들어요.",
        ),
  );
  if (engine.paid && engine.ownServer)
    lines.push(t("This is registered as your own server.", "내 서버로 등록해요."));
  return lines;
}

const LEGACY_KOREAN_OPERATION_LINE = /^분류: (create|read|update|delete)$/u;
export function classifiedPrompt(
  prompt: string,
  options?: { operation?: unknown } | null,
): { title: string; details: string; operation?: Operation } {
  const lines = prompt.split("\n");
  const tagged = lines.findIndex(
    (line, index) => index > 0 && LEGACY_KOREAN_OPERATION_LINE.test(line),
  );
  const written = tagged > 0 ? lines[tagged]?.match(LEGACY_KOREAN_OPERATION_LINE)?.[1] : undefined;
  const operation = [options?.operation, written].find(isOperation);
  if (!operation) return { title: prompt, details: "" };
  return {
    title: lines[0] ?? "",
    details: lines.filter((_, index) => index > 0 && index !== tagged).join("\n"),
    operation,
  };
}

export function connectorSource(origin: string | null): string {
  const t = currentText();
  if (!origin) return t("Made here", "직접 만듦");
  const [kind, ...rest] = origin.split(":");
  const where = rest.join(":");
  if (kind === "git") return `Git · ${where}`;
  if (kind === "local") return t("Folder · {path}", "폴더 · {path}", { path: where });
  return where;
}
