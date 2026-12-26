import { approvalRule } from "./risk.ts";
import { text as t } from "./language.ts";
import type { AppRequest } from "./types.ts";
import type { ApprovalBlock, ApprovalPresentation } from "./approval-shape.ts";

type Fields = Record<string, unknown>;
type Context = {
  reason?: string;
  cwd?: string;
  summary?: string;
  tab?: { host: string; title: string; id?: string };
};
const fields = (v: unknown): Fields =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Fields) : {};
const text = (v: unknown) => (typeof v === "string" ? v : "");
const hidden = () => t("[hidden]", "[가림]");
const sensitive =
  /(password|passwd|passphrase|secret|token|authorization|cookie|api.?key|private.?key|credential|login|otp|auth.?code|verification.?code|card.?number|security.?code|^pin$|^cvv$|^cvc$|^env$|^headers$|user.?name|one.?time|cc-(number|csc|exp)|비밀번호|인증번호|보안코드|카드번호)/i;
function safeText(value: string) {
  return value
    .replace(/(https?:\/\/)[^/\s@]+@/gi, `$1${hidden()}@`)
    .replace(
      /([?&#][\w.-]*(?:key|sig|signature|auth|code|session|credential|password|token|secret)[\w.-]*=)[^&#\s"']+/gi,
      `$1${hidden()}`,
    )
    .replace(/(?:Bearer|Basic)\s+[^\s"']+/gi, hidden())
    .replace(
      /((?:password|passwd|token|api[_-]?key|secret|authorization|cookie|otp|pin)["']?\s*(?:[=:]\s*|\s+))("[^"]*"|'[^']*'|[^\s,;]+)/gi,
      `$1${hidden()}`,
    )
    .replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?-----END [^-]*PRIVATE KEY-----/g, hidden());
}

function latest(value: string) {
  const clean = value.replace(/\s+/g, " ").trim();
  return clean.length > 300 ? clean.slice(clean.length - 299).trimStart() : clean;
}

async function currentTab(
  tool: string,
  input: Fields,
  request: AppRequest,
): Promise<Context["tab"]> {
  if (tool !== "browser_control" && tool !== "browser") return;
  if (tool === "browser" && !input.tabId) return;
  const action = tool === "browser_control" ? "tabs" : "list";
  const { org, profileId } = input;
  const result = fields(await request(tool, { action, org, profileId }, 5000));
  if (result.error || (profileId && profileId !== result.profileId) || (org && org !== result.org))
    return;
  const data = tool === "browser_control" ? fields(result.value) : result;
  const id = input.tabId ?? input.target ?? data.selectedTabId;
  if (!id || !Array.isArray(data.tabs)) return;
  const row = data.tabs.map(fields).find((t) => (t.targetId ?? t.tabId) === String(id));
  if (!row || !URL.canParse(text(row.url))) return;
  const url = new URL(text(row.url));
  if (!["http:", "https:"].includes(url.protocol) || !url.host) return;
  return { host: url.host, title: safeText(text(row.title)), id: String(id) };
}

export function stepSummary(value: string) {
  return safeText(latest(value));
}

export async function appApproval(
  tool: string,
  input: unknown,
  request: AppRequest,
  context: Context,
) {
  const values = fields(input);
  const rule = approvalRule(tool, text(values.action));
  const tab = rule?.tab ? await currentTab(tool, values, request) : undefined;
  return { presentation: presentApproval(tool, input, { ...context, tab }), tab };
}

const labels = () => ({
  command: t("Command to run", "실행할 명령"),
  message: t("Message to send", "보낼 내용"),
  amount: t("Amount", "금액"),
  code: t("Code to run", "실행할 코드"),
  input: t("Input", "입력"),
});
const kinds: Record<string, ApprovalBlock["kind"]> = {
  script: "code",
  code: "code",
  diff: "code",
  command: "command",
  message: "message",
  amount: "amount",
  price: "amount",
  total: "amount",
};

export function presentApproval(
  tool: string,
  input: unknown,
  context: Context = {},
): ApprovalPresentation {
  const values = fields(input);
  const rule = approvalRule(tool, text(values.action));
  const targets: ApprovalPresentation["targets"] = [];
  const blocks: ApprovalBlock[] = [];
  const mask = hidden();
  const names = labels();
  const description = safeText(
    text(values.reason) ||
      text(values.description) ||
      text(values.justification) ||
      latest(context.summary ?? ""),
  );
  if (context.tab) {
    targets.push({ label: t("Site", "사이트"), value: context.tab.host });
    if (context.tab.title) targets.push({ label: t("Tab title", "탭 제목"), value: context.tab.title });
  }
  const visit = (raw: unknown, path: string, field: string, key: string) => {
    const row = fields(raw);
    const privateValue =
      sensitive.test(key) ||
      ["key", "name", "type", "field", "label", "selector", "autocomplete"].some((name) =>
        sensitive.test(text(row[name])),
      );
    const value = privateValue ? mask : raw;
    if (Array.isArray(value) && value.length) {
      value.forEach((item, i) => visit(item, path + "[" + i + "]", field, key));
      return;
    }
    if (value && typeof value === "object" && Object.keys(value).length) {
      for (const [name, item] of Object.entries(value)) {
        visit(item, path ? path + "." + name : name, field ? field + "." + name : name, name);
      }
      return;
    }
    const body = safeText(typeof value === "string" ? value : (JSON.stringify(value) ?? ""));
    const label = rule?.targets[field];
    if (typeof label === "string" && body && body !== mask && value != null)
      targets.push({ label, value: body });
    const explicit = rule?.content?.[key];
    const kind =
      typeof explicit === "string" ? explicit : Object.hasOwn(kinds, key) ? kinds[key] : "input";
    const caption = rule?.labels?.[key];
    const fallback = kind === "input" ? safeText(path) || names.input : names[kind];
    blocks.push({ kind, label: typeof caption === "string" ? caption : fallback, body });
  };
  if (Array.isArray(input) && tool === "settings") visit(input, "changes", "changes", "changes");
  else visit(input, "", "", "");
  if (rule?.targets.cwd && !values.cwd && !values.id && context.cwd)
    targets.push({ label: rule.targets.cwd, value: safeText(context.cwd) });
  const missingCommand =
    rule?.requiresCommand && !blocks.some((b) => b.kind === "command" && b.body.trim());
  const unverified = rule?.tab ? !context.tab : !targets.length || !!missingCommand;
  return {
    title: rule?.title ?? safeText(tool),
    reason: safeText(context.reason ?? "") || t("This is set to ask before running.", "실행 전에 승인을 받도록 설정돼 있어요."),
    targets,
    blocks,
    expanded: !rule || unverified,
    unverified,
    ...(description ? { description } : {}),
  };
}
