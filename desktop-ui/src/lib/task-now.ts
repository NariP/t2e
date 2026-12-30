import type { Text } from "@/features/organizations/language";
import { optionalSync } from "./error-text.ts";
import { terms } from "./recognition.ts";

export type Progress = {
  said?: string | null;
  text?: string;
  detail?: string;
  at?: number;
  steps: number;
  error?: string | null;
};

type ToolKind =
  | "command"
  | "read"
  | "edit"
  | "write"
  | "grep"
  | "glob"
  | "fetch"
  | "search"
  | "subtask"
  | "todo"
  | "toolSearch"
  | "t2e";
const tools: Record<string, ToolKind> = {
  Bash: "command",
  run_command: "command",
  Read: "read",
  read_file: "read",
  Edit: "edit",
  MultiEdit: "edit",
  Write: "write",
  write_file: "write",
  Grep: "grep",
  Glob: "glob",
  WebFetch: "fetch",
  WebSearch: "search",
  search_web: "search",
  Task: "subtask",
  manage_subagents: "subtask",
  TodoWrite: "todo",
  update_steps: "todo",
  ToolSearch: "toolSearch",
  call_mcp_tool: "t2e",
  mcp__t2e__t2e: "t2e",
};
function toolLabels(t: Text): Record<ToolKind, string> {
  return {
    command: t("Run a command", "명령 실행"),
    read: t("Read a file", "파일 읽기"),
    edit: t("Edit a file", "파일 수정"),
    write: t("Write a file", "파일 작성"),
    grep: t("Search code", "코드 찾기"),
    glob: t("Find files", "파일 찾기"),
    fetch: t("Read a web page", "웹 페이지 읽기"),
    search: t("Search the web", "웹 검색"),
    subtask: t("Subtask", "하위 작업"),
    todo: t("Update to-dos", "할 일 정리"),
    toolSearch: t("Find tools", "도구 찾기"),
    t2e: t("T2E tool", "티투이 도구"),
  };
}
type CommandKind =
  | "media"
  | "test"
  | "check"
  | "build"
  | "install"
  | "git"
  | "download"
  | "browse"
  | "script";
const commands: [RegExp, CommandKind][] = [
  [/\b(render|ffmpeg|blender)\b/, "media"],
  [/\b(test|jest|vitest|pytest|playwright)\b/, "test"],
  [/\b(tsc|check-types|typecheck|lint|clippy|biome|eslint)\b/, "check"],
  [/\b(build|compile)\b/, "build"],
  [/\b(npm|pnpm|yarn|pip|brew|cargo)\s+(i|ci|install|add|fetch)\b/, "install"],
  [/\bgit\b/, "git"],
  [/\b(curl|wget)\b/, "download"],
  [/\b(rg|grep|find|ls|sed -n|cat|head|tail|wc|du)\b/, "browse"],
  [/\b(python3?|node|ruby|deno|bun)\b/, "script"],
];
function commandLabels(t: Text): Record<CommandKind, string> {
  return {
    media: t("Process video and images", "영상·이미지 처리"),
    test: t("Run tests", "테스트 실행"),
    check: t("Check code", "코드 검사"),
    build: t("Build", "빌드"),
    install: t("Install", "설치"),
    git: t("Review changes", "변경 내용 확인"),
    download: t("Download from the internet", "인터넷에서 받기"),
    browse: t("Look through files", "파일 살펴보기"),
    script: t("Run a script", "스크립트 실행"),
  };
}

function commandName(t: Text, command: string) {
  const kind = commands.find(([pattern]) => pattern.test(command))?.[1];
  return kind ? commandLabels(t)[kind] : t("Run a command", "명령 실행");
}
const fileName = (path: unknown) =>
  String(path ?? "")
    .split("/")
    .pop() ?? "";

export const COMMAND_START = "t2e:command:start";
export function activityDetail(t: Text, detail: string): string {
  return detail === COMMAND_START ? t("Running", "실행 중") : detail;
}

const APP_TOOL_PREFIX = "mcp__t2e__";
function appToolAction(text: string): string {
  return text.startsWith(APP_TOOL_PREFIX) && !tools[text] ? text.slice(APP_TOOL_PREFIX.length) : "";
}

export function activityText(t: Text, text: string, detail = ""): string {
  if (/^(\/bin\/)?(zsh|bash|sh) -l?c /.test(text)) return commandName(t, text);
  const action = appToolAction(text);
  if (action) return `${toolLabels(t).t2e} · ${action}`.slice(0, 120);
  const name = text.replace(/^T2E · /, "");
  const isNamedT2eTool = text.startsWith("T2E · ");
  const kind = isNamedT2eTool ? "t2e" : tools[name];
  if (!kind) return name.split("\n")[0]?.slice(0, 120) ?? "";
  const tool = isNamedT2eTool
    ? t("T2E tool {name}", "티투이 도구 {name}", { name })
    : toolLabels(t)[kind];
  let target = "";
  optionalSync(() => {
    const input = JSON.parse(detail) as Record<string, unknown>;
    if (input.command) target = String(input.description ?? commandName(t, String(input.command)));
    else if (kind === "t2e" && !isNamedT2eTool)
      target = String(input.action ?? input.ToolName ?? "");
    else
      target =
        fileName(input.file_path ?? input.path ?? input.Path) ||
        String(input.description ?? input.pattern ?? input.query ?? input.url ?? "");
  });
  if (kind === "command" && target) return target.slice(0, 120);
  return (target ? `${tool} · ${target}` : tool).slice(0, 120);
}

export function lastActivityText(
  t: Text,
  activities: readonly { text: string; detail?: string }[] | undefined,
): string {
  const last = activities?.at(-1);
  return last ? activityText(t, last.text, last.detail) : "";
}

const progressPrefix = new RegExp(
  String.raw`^(?:${terms("progress", "ko").replaceAll(" ", "\\s*")}|${terms("progress", "en")})\s*[:：]\s*`,
  "iu",
);

const plain = (text: string) =>
  text
    .replace(/\[([^\]\n]+)\]\([^)\n]+\)/g, "$1")
    .replace(/\[([^\]\n]+)\]\([^)\n]*$/g, "$1")
    .replace(progressPrefix, "")
    .replaceAll(" — ", " - ")
    .replaceAll("—", "-")
    .replaceAll(" -- ", " - ")
    .replaceAll("--", "-")
    .replace(/[*`#>]/g, "")
    .replace(/\s+/g, " ")
    .trim();
export function progressLine(t: Text, progress: Progress | undefined) {
  if (!progress) return "";
  const doing = progress.text ? activityText(t, progress.text, progress.detail) : "";
  return plain(progress.said ?? "") || doing;
}

type Reason = "empty" | "locked" | "interrupted";
const reasons: [RegExp, Reason][] = [
  [/empty reply/i, "empty"],
  [/database is locked/i, "locked"],
  [/interrupted/i, "interrupted"],
];
function reasonLabels(t: Text): Record<Reason, string> {
  return {
    empty: t("The reply was empty.", "답이 비어 있었어요."),
    locked: t("Saving was briefly blocked, so it stopped.", "저장이 잠시 막혀 멈췄어요."),
    interrupted: t("The run was cut off partway.", "실행이 중간에 끊겼어요."),
  };
}
export function failureReason(t: Text, error: string) {
  const known = reasons.find(([pattern]) => pattern.test(error))?.[1];
  if (known) return reasonLabels(t)[known];
  return plain(error.split("\n")[0] ?? "") || t("It failed.", "실패했어요.");
}
