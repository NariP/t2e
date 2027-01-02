import { basename, isAbsolute, resolve } from "node:path";
import { stepSummary } from "./approval-presentation.ts";
import type { ApprovalPresentation } from "./approval-shape.ts";
import { classifyFileWrite, shellRisk } from "./risk.ts";
import type { Ask, AskReply, Emit } from "./types.ts";
import { text as t } from "./language.ts";

export type Scope = { key: string; label: string };
export type ScopeContext = {
  cwd?: string;
  workDirs?: string[];
  tab?: { host: string; id?: string };
};
type Fields = Record<string, unknown>;

const fields = (v: unknown): Fields =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Fields) : {};
const text = (v: unknown) => (typeof v === "string" ? v : "");

const browserTools = new Set([
  "browser",
  "browser_control",
  "chrome_profile",
  "agent_browser",
  "playwright_browser",
]);
const browserActions = () =>
  ({
    open: t("Open pages", "웹페이지 열기"),
    show: t("Show tabs", "탭 보기"),
    navigate: t("Go to pages", "웹페이지 이동"),
    back: t("Go back", "뒤로 가기"),
    forward: t("Go forward", "앞으로 가기"),
    reload: t("Refresh", "새로고침"),
    scroll: t("Scroll", "스크롤"),
    search: t("Search pages", "페이지 검색"),
    link: t("Open links", "링크 열기"),
    close: t("Close tabs", "탭 닫기"),
    sound: t("Turn sound on or off", "소리 켜고 끄기"),
    evaluate: t("Run scripts", "웹페이지에서 스크립트 실행"),
  }) as Record<string, string>;
const groupedBrowserActions = new Set(Object.keys(browserActions()));
const addressed = new Set(["open", "navigate"]);

const readPrograms = new Set([
  "ls",
  "cat",
  "head",
  "tail",
  "wc",
  "pwd",
  "grep",
  "rg",
  "which",
  "file",
  "stat",
  "du",
  "df",
  "date",
  "echo",
]);
const readGit = new Set(["status", "log", "diff", "show"]);
const subcommandPrograms = new Set([
  "git",
  "pnpm",
  "npm",
  "yarn",
  "bun",
  "cargo",
  "go",
  "gh",
  "docker",
  "make",
  "uv",
  "pip",
]);
const runnerSubcommands = new Set(["dlx", "exec", "x"]);
const neverGrouped = new Set([
  "sh",
  "bash",
  "zsh",
  "fish",
  "dash",
  "node",
  "deno",
  "python",
  "python3",
  "ruby",
  "perl",
  "php",
  "osascript",
  "eval",
  "exec",
  "source",
  ".",
  "env",
  "sudo",
  "su",
  "doas",
  "ssh",
  "scp",
  "sftp",
  "rsync",
  "curl",
  "wget",
  "http",
  "nc",
  "telnet",
  "ftp",
  "open",
  "rm",
  "rmdir",
  "mv",
  "dd",
  "mkfs",
  "shred",
  "truncate",
  "chmod",
  "chown",
  "ln",
  "kill",
  "killall",
  "pkill",
  "find",
  "xargs",
  "npx",
  "pnpx",
  "bunx",
]);
const compound = /[;\n`]|\$\(/;
const shellWrapper = /^(?:\S*\/)?(?:ba|z)?sh\s+-l?c\s+(['"])([\s\S]*)\1$/;
const pipeFilters = new Set(["head", "tail", "grep", "rg", "wc"]);
const multiTenantSuffixes = new Set([
  "vercel.app",
  "github.io",
  "pages.dev",
  "netlify.app",
  "run.app",
  "web.app",
  "cloudfront.net",
]);
const twoLabelTlds = new Set([
  "co.kr",
  "or.kr",
  "go.kr",
  "ac.kr",
  "ne.kr",
  "co.jp",
  "ne.jp",
  "co.uk",
  "org.uk",
  "com.au",
]);
const browseActions = new Set([
  "open",
  "show",
  "navigate",
  "back",
  "forward",
  "reload",
  "scroll",
  "search",
]);

function unwrap(command: unknown) {
  const joined = Array.isArray(command) ? shellJoin(command.map(String)) : text(command);
  const trimmed = joined.trim();
  const inner = trimmed.match(shellWrapper);
  return (inner ? inner[2] : trimmed).trim();
}

function shellJoin(parts: string[]) {
  if (parts.length === 3 && /(?:^|\/)(?:ba|z)?sh$/.test(parts[0]) && /^-l?c$/.test(parts[1]))
    return parts[2];
  return parts.join(" ");
}

function splitChain(line: string, sep: "&&" | "|"): string[] | null {
  const parts: string[] = [];
  let quote: "'" | '"' | null = null;
  let escape = false;
  let start = 0;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (escape) {
      escape = false;
      continue;
    }
    if (ch === "\\" && quote !== "'") {
      escape = true;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = quote === ch ? null : quote ?? ch;
      continue;
    }
    if (quote) continue;
    if (ch === "<" || ch === ">") return null;
    if (sep === "&&") {
      if (ch === "&" && line[i + 1] === "&") {
        parts.push(line.slice(start, i).trim());
        i += 1;
        start = i + 1;
        continue;
      }
      if (ch === "&") return null;
    } else if (ch === "|" && line[i + 1] === "|") {
      return null;
    } else if (ch === "|") {
      parts.push(line.slice(start, i).trim());
      start = i + 1;
    }
  }
  if (quote || escape) return null;
  parts.push(line.slice(start).trim());
  return parts.every(Boolean) ? parts : null;
}

function insideRoot(target: string, cwd: string, workDirs: string[] = []): string | null {
  const clean = target.replace(/^['"]|['"]$/g, "").trim();
  if (!clean || clean.startsWith("~")) return null;
  const base = cwd || process.cwd();
  const abs = resolve(isAbsolute(clean) ? clean : resolve(base, clean));
  const roots = [cwd, ...workDirs].filter(Boolean).map((r) => resolve(r));
  if (!roots.length) return null;
  return roots.some((root) => abs === root || abs.startsWith(root.endsWith("/") ? root : `${root}/`))
    ? abs
    : null;
}

function singleCommandScope(line: string, cwd = ""): Scope | null {
  if (!line || compound.test(line) || /[|&<>]/.test(line)) return null;
  if (shellRisk(line, cwd).risk !== "low") return null;
  const words = line.split(/\s+/);
  if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0])) return null;
  const program = basename(words[0]);
  if (neverGrouped.has(program) || program === "cd") return null;
  const sub = words.slice(1).find((w) => !w.startsWith("-"));
  if (readPrograms.has(program) || (program === "git" && sub && readGit.has(sub)))
    return {
      key: "command|read",
      label: t("Read commands (git status, ls, cat and similar)", "읽기 명령(git status·ls·cat 등)"),
    };
  if (!subcommandPrograms.has(program))
    return { key: `command|${program}`, label: t("{program} commands", "{program} 명령", { program }) };
  if (!sub || runnerSubcommands.has(sub)) return null;
  return {
    key: `command|${program} ${sub}`,
    label: t("{program} {sub} commands", "{program} {sub} 명령", { program, sub }),
  };
}

export function commandScope(command: unknown, cwd = "", workDirs: string[] = []): Scope | null {
  const line = unwrap(command);
  if (!line || compound.test(line)) return null;
  const andParts = splitChain(line, "&&");
  if (!andParts) return null;
  let effectiveCwd = cwd;
  let mainExpr = line;
  if (andParts.length > 2) return null;
  if (andParts.length === 2) {
    const cdMatch = andParts[0].match(/^cd\s+(.+)$/);
    if (!cdMatch) return null;
    const moved = insideRoot(cdMatch[1], cwd, workDirs);
    if (!moved) return null;
    effectiveCwd = moved;
    mainExpr = andParts[1];
  }
  const pipeParts = splitChain(mainExpr, "|");
  if (!pipeParts) return null;
  for (const stage of pipeParts.slice(1)) {
    if (shellRisk(stage, effectiveCwd).risk !== "low") return null;
    const filterProg = basename(stage.split(/\s+/)[0]);
    if (!pipeFilters.has(filterProg)) return null;
  }
  return singleCommandScope(pipeParts[0], effectiveCwd);
}

function inside(paths: string[], context: ScopeContext) {
  return (
    paths.length > 0 &&
    paths.every(
      (path) =>
        classifyFileWrite(path, context.cwd, { workDirs: context.workDirs }).risk === "low",
    )
  );
}

function fileScope(tool: string, input: Fields, context: ScopeContext): Scope | null {
  const paths = [...filePaths(input), ...(typeof input.grantRoot === "string" && input.grantRoot ? [input.grantRoot] : [])];
  if (!inside(paths, context)) return null;
  return { key: `file|${tool}`, label: t("File changes in the work folder", "작업 폴더 안 파일 변경") };
}

function hostOf(value: unknown) {
  if (!URL.canParse(text(value))) return "";
  const url = new URL(text(value));
  return ["http:", "https:"].includes(url.protocol) ? url.host : "";
}

function siteDomain(host: string): string {
  const clean = host.trim().toLowerCase();
  if (!clean) return "";
  if (clean.startsWith("[")) return clean;
  const colon = clean.lastIndexOf(":");
  const name = colon > -1 ? clean.slice(0, colon) : clean;
  if (name === "localhost" || /^\d+(?:\.\d+){3}$/.test(name)) return clean;
  const labels = name.split(".").filter(Boolean);
  if (labels.length <= 2) return name;
  const lastTwo = labels.slice(-2).join(".");
  if (multiTenantSuffixes.has(lastTwo) || twoLabelTlds.has(lastTwo)) {
    return labels.slice(-3).join(".");
  }
  return lastTwo;
}

function browserScope(tool: string, input: Fields, context: ScopeContext): Scope | null {
  const action = text(input.action);
  if (!groupedBrowserActions.has(action)) return null;
  const host = addressed.has(action) ? hostOf(input.url) : (context.tab?.host ?? "");
  if (!host) return null;
  const tab = context.tab?.id ?? text(input.tabId ?? input.target);
  if (!tab && action !== "open") return null;
  const site = siteDomain(host);
  if (!site) return null;
  const group = browseActions.has(action) ? "browse" : action;
  const owner = `${text(input.org)}/${text(input.profileId)}`;
  const what = browseActions.has(action) ? t("Browse pages", "웹페이지 탐색") : browserActions()[action];
  return {
    key: `browser|${tool}|${group}|${site}|${owner}`,
    label: t("{what} on {site}", "{site} {what}", { site, what }),
  };
}

const fileTools = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit", "fileChange"]);
const terminalCommand = new Set(["write", "run"]);
const commandTools = new Set(["Bash", "commandExecution"]);

export function approvalScope(tool: string, raw: unknown, context: ScopeContext = {}): Scope | null {
  const input = fields(raw);
  if (browserTools.has(tool)) return browserScope(tool, input, context);
  if (fileTools.has(tool)) return fileScope(tool, input, context);
  if (commandTools.has(tool))
    return commandScope(input.command, text(input.cwd) || context.cwd, context.workDirs);
  if (tool === "terminal") {
    const action = text(input.action);
    if (terminalCommand.has(action))
      return commandScope(input.text ?? input.input ?? input.command, context.cwd, context.workDirs);
    return ["open", "close"].includes(action)
      ? {
          key: `terminal|${action}`,
          label: action === "open" ? t("Open a terminal", "터미널 열기") : t("Close a terminal", "터미널 닫기"),
        }
      : null;
  }
  return null;
}

const norm = (value: string) => value.replace(/\s+/g, " ").trim();
const absolute = (path: string, cwd?: string) =>
  resolve(isAbsolute(path) ? path : resolve(cwd || process.cwd(), path));
const appTargetFields = ["targetId", "to", "recipient", "noticeId", "connectorId", "name", "id", "path", "url", "key"];

function appTarget(input: Fields) {
  for (const name of appTargetFields) {
    const value = input[name];
    if ((typeof value === "string" && value.trim()) || typeof value === "number") return norm(String(value));
  }
  const first = Array.isArray(input.changes) ? fields(input.changes[0]) : {};
  return norm(text(first.key));
}

function filePaths(input: Fields) {
  return [
    input.file_path,
    input.notebook_path,
    input.path,
    ...(Array.isArray(input.paths) ? input.paths : []),
    ...Object.keys(fields(input.changes)),
  ].filter((p): p is string => typeof p === "string" && !!p);
}

export function planKeys(tool: string, raw: unknown, context: ScopeContext = {}): string[] | null {
  const input = fields(raw);
  if (commandTools.has(tool)) {
    const line = unwrap(input.command);
    return line ? [`cmd|${norm(line)}`] : null;
  }
  if (tool === "terminal" && terminalCommand.has(text(input.action))) {
    const line = unwrap(input.text ?? input.input ?? input.command);
    return line ? [`cmd|${norm(line)}`] : null;
  }
  if (fileTools.has(tool)) {
    const paths = filePaths(input);
    return paths.length ? paths.map((p) => `file|${absolute(p, context.cwd)}`) : null;
  }
  const action = text(input.action ?? input.operation);
  if (browserTools.has(tool)) {
    const host = addressed.has(action) ? hostOf(input.url) : (context.tab?.host ?? "");
    return host ? [`browser|${tool}|${action}|${host}`] : null;
  }
  const target = appTarget(input);
  return target ? [`app|${tool}|${action}|${target}`] : null;
}

export type PlannedStep = { tool: string; action?: string; target?: string; command?: string };

export function plannedKey(step: PlannedStep, cwd?: string): string | null {
  const target = norm(step.target ?? "");
  if (step.command || commandTools.has(step.tool) || step.tool === "terminal") {
    const line = unwrap(step.command ?? step.target);
    return line ? `cmd|${norm(line)}` : null;
  }
  if (!target) return null;
  if (fileTools.has(step.tool)) return `file|${absolute(target, cwd)}`;
  const action = norm(step.action ?? "");
  if (browserTools.has(step.tool)) return `browser|${step.tool}|${action}|${hostOf(target) || target}`;
  return `app|${step.tool}|${action}|${target}`;
}

export function approvalStep(tool: string, raw: unknown, context: ScopeContext = {}) {
  return { scope: approvalScope(tool, raw, context), plan: planKeys(tool, raw, context) };
}

function detailOf(presentation: ApprovalPresentation) {
  const command = presentation.blocks.find((b) => b.kind === "command")?.body;
  const target = presentation.targets.map((t) => `${t.label} ${t.value}`).join(" · ");
  return (command || target || presentation.title).replace(/\s+/g, " ").trim().slice(0, 200);
}

export const PLAN_FIRST_AFTER = 3;
export const PLAN_FIRST = {
  error:
    "You have already shown 3 approval cards. Put the remaining steps on one approval_plan card, get it approved, then continue. Only commands identical to a plan command, apart from whitespace, skip asking.",
  code: "plan_required",
  useInstead: "approval_plan",
} as const;

export class RunApprovals {
  private granted = new Set<string>();
  private planned = new Set<string>();
  private emit: Emit = () => {};
  private task = "";
  private progress = "";
  private planFirst = false;
  private cards = 0;
  private planApproved = false;

  configure(options: { emit: Emit; task?: string; planFirst?: boolean }) {
    this.emit = options.emit;
    this.task = stepSummary(options.task ?? "");
    this.planFirst = options.planFirst ?? false;
  }

  noteProgress(value: string) {
    if (value.trim()) this.progress = value;
  }

  covers(scope: Scope | null) {
    return !!scope && this.granted.has(scope.key);
  }

  async approve(
    ask: Ask,
    title: string,
    presentation: ApprovalPresentation,
    step: { scope: Scope | null; plan?: string[] | null },
  ): Promise<AskReply> {
    const { scope, plan } = step;
    if (plan?.length && plan.every((key) => this.planned.has(key))) {
      this.emit({
        type: "activity",
        text: t("Ran as planned · {title}", "계획대로 실행 · {title}", { title: presentation.title }).slice(0, 200),
        detail: detailOf(presentation),
      });
      return { allow: true };
    }
    if (scope && this.granted.has(scope.key)) {
      this.emit({
        type: "activity",
        text: t("Allowed automatically · {title}", "자동 허용 · {title}", { title: presentation.title }).slice(0, 200),
        detail: detailOf(presentation),
      });
      return { allow: true };
    }
    if (this.planFirst && !this.planApproved && this.cards >= PLAN_FIRST_AFTER) {
      this.emit({
        type: "activity",
        text: t("Plan first · {title}", "계획 먼저 · {title}", { title: presentation.title }).slice(0, 200),
        detail: detailOf(presentation),
      });
      return { allow: false, refusal: PLAN_FIRST };
    }
    this.cards += 1;
    const description = presentation.description || stepSummary(this.progress);
    const card: ApprovalPresentation = {
      ...presentation,
      ...(description ? { description } : {}),
      ...(this.task ? { task: this.task } : {}),
      ...(scope ? { runGrant: scope.label } : {}),
    };
    const reply = await ask("permission", title, card);
    if (reply.allow && reply.scope === "run" && scope) this.granted.add(scope.key);
    return reply;
  }

  async approvePlan(
    ask: Ask,
    plan: { presentation: ApprovalPresentation; keys: string[] },
  ): Promise<AskReply> {
    const card = { ...plan.presentation, ...(this.task ? { task: this.task } : {}) };
    const reply = await ask("permission", card.title, card);
    if (reply.allow) {
      this.planApproved = true;
      for (const key of plan.keys) this.planned.add(key);
    }
    return { allow: reply.allow };
  }
}

export const runApprovals = new RunApprovals();
