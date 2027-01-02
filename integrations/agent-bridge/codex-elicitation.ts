import { terms } from "./recognition.ts";
import { text as t } from "./language.ts";
type Reply = { allow?: boolean; answers?: Record<string, string> };
type Ask = (
  kind: "permission" | "question",
  title: string,
  details?: string,
  questions?: unknown[],
) => Promise<Reply>;
type Field = { type?: string; title?: string; description?: string; enum?: unknown[]; oneOf?: { const?: unknown; title?: string }[] };
export type ElicitationResult = {
  action: "accept" | "decline";
  content: Record<string, unknown> | null;
  _meta: null;
};

const declined: ElicitationResult = { action: "decline", content: null, _meta: null };
const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
const text = (value: unknown) => (typeof value === "string" ? value : "");

function choices(field: Field): string[] {
  if (field.type === "boolean") return ["true", "false"];
  if (Array.isArray(field.enum)) return field.enum.map(String);
  return (field.oneOf ?? []).map((option) => String(option.const ?? option.title ?? ""));
}

const affirmative = new RegExp(`^(?:${terms("yes_answers")})$`, "i");

function typed(field: Field, answer: string): unknown {
  if (field.type === "boolean") return affirmative.test(answer.trim());
  if (field.type === "number" || field.type === "integer") {
    const value = Number(answer);
    return Number.isFinite(value) ? value : answer;
  }
  return answer;
}

function toolDetails(message: string, meta: Record<string, unknown>) {
  const params = meta.tool_params ?? meta.toolParams;
  if (params === undefined) return message;
  return `${message}\n\n${JSON.stringify(params, null, 2).slice(0, 4000)}`;
}

export async function answerElicitation(ask: Ask, params: Record<string, unknown>): Promise<ElicitationResult> {
  const server = text(params.serverName) || t("Connector", "커넥터");
  const message = text(params.message);
  if (params.mode === "url") {
    const reply = await ask("permission", t("{server} confirmation request", "{server} 확인 요청", { server }), `${message}\n${text(params.url)}`);
    return reply.allow ? { action: "accept", content: null, _meta: null } : declined;
  }
  const schema = record(params.requestedSchema);
  const fields = Object.entries(record(schema.properties)) as [string, Field][];
  if (!fields.length) {
    const reply = await ask("permission", t("Approve the {server} connector run", "{server} 커넥터 실행 승인", { server }), toolDetails(message, record(params._meta)));
    return reply.allow ? { action: "accept", content: {}, _meta: null } : declined;
  }
  const questions = fields.map(([id, field]) => {
    const options = choices(field).map((label) => ({ label }));
    return {
      id,
      header: server,
      question: field.title || field.description || id,
      ...(options.length ? { options } : {}),
    };
  });
  const reply = await ask("question", t("{server} confirmation request", "{server} 확인 요청", { server }), message, questions);
  if (reply.allow === false || !reply.answers) return declined;
  const required = Array.isArray(schema.required) ? schema.required.map(String) : [];
  const content: Record<string, unknown> = {};
  for (const [id, field] of fields) {
    const answer = reply.answers[id]?.trim() ?? "";
    if (answer) content[id] = typed(field, answer);
    else if (required.includes(id)) return declined;
  }
  return { action: "accept", content, _meta: null };
}
