import { optionalSync } from "./error-text.ts";

export type Progress = {
  said?: string | null;
  text?: string;
  detail?: string;
  at?: number;
  steps: number;
  error?: string | null;
};

const tools: Record<string, string> = {
  Bash: "명령 실행",
  run_command: "명령 실행",
  Read: "파일 읽기",
  read_file: "파일 읽기",
  Edit: "파일 수정",
  MultiEdit: "파일 수정",
  Write: "파일 작성",
  write_file: "파일 작성",
  Grep: "코드 찾기",
  Glob: "파일 찾기",
  WebFetch: "웹 페이지 읽기",
  WebSearch: "웹 검색",
  search_web: "웹 검색",
  Task: "하위 작업",
  manage_subagents: "하위 작업",
  TodoWrite: "할 일 정리",
  update_steps: "할 일 정리",
  ToolSearch: "도구 찾기",
  call_mcp_tool: "티투이 도구",
  mcp__t2e__t2e: "티투이 도구",
};
const commands: [RegExp, string][] = [
  [/\b(render|ffmpeg|blender)\b/, "영상·이미지 처리"],
  [/\b(test|jest|vitest|pytest|playwright)\b/, "테스트 실행"],
  [/\b(tsc|check-types|typecheck|lint|clippy|biome|eslint)\b/, "코드 검사"],
  [/\b(build|compile)\b/, "빌드"],
  [/\b(npm|pnpm|yarn|pip|brew|cargo)\s+(i|ci|install|add|fetch)\b/, "설치"],
  [/\bgit\b/, "변경 내용 확인"],
  [/\b(curl|wget)\b/, "인터넷에서 받기"],
  [/\b(rg|grep|find|ls|sed -n|cat|head|tail|wc|du)\b/, "파일 살펴보기"],
  [/\b(python3?|node|ruby|deno|bun)\b/, "스크립트 실행"],
];

const commandName = (command: string) =>
  commands.find(([pattern]) => pattern.test(command))?.[1] ?? "명령 실행";
const fileName = (path: unknown) =>
  String(path ?? "")
    .split("/")
    .pop() ?? "";

export function activityText(text: string, detail = ""): string {
  if (/^(\/bin\/)?(zsh|bash|sh) -l?c /.test(text)) return commandName(text);
  const name = text.replace(/^T2E · /, "");
  const tool = text.startsWith("T2E · ") ? `티투이 도구 ${name}` : tools[name];
  if (!tool) return name.split("\n")[0]?.slice(0, 120) ?? "";
  let target = "";
  optionalSync(() => {
    const input = JSON.parse(detail) as Record<string, unknown>;
    if (input.command) target = String(input.description ?? commandName(String(input.command)));
    else if (tool === "티투이 도구") target = String(input.action ?? input.ToolName ?? "");
    else
      target =
        fileName(input.file_path ?? input.path ?? input.Path) ||
        String(input.description ?? input.pattern ?? input.query ?? input.url ?? "");
  });
  if (tool === "명령 실행" && target) return target.slice(0, 120);
  return (target ? `${tool} · ${target}` : tool).slice(0, 120);
}

const plain = (text: string) =>
  text
    .replace(/\[([^\]\n]+)\]\([^)\n]+\)/g, "$1")
    .replace(/\[([^\]\n]+)\]\([^)\n]*$/g, "$1")
    .replace(/^(?:진행\s*중|진행중)\s*[:：]\s*/u, "")
    .replaceAll(" — ", " - ")
    .replaceAll("—", "-")
    .replaceAll(" -- ", " - ")
    .replaceAll("--", "-")
    .replace(/[*`#>]/g, "")
    .replace(/\s+/g, " ")
    .trim();
export function progressLine(progress: Progress | undefined) {
  if (!progress) return "";
  const doing = progress.text ? activityText(progress.text, progress.detail) : "";
  return plain(progress.said ?? "") || doing;
}

const reasons: [RegExp, string][] = [
  [/empty reply/i, "답이 비어 있었어요."],
  [/database is locked/i, "저장이 잠시 막혀 멈췄어요."],
  [/interrupted/i, "실행이 중간에 끊겼어요."],
];
export function failureReason(error: string) {
  const known = reasons.find(([pattern]) => pattern.test(error))?.[1];
  return known ?? (plain(error.split("\n")[0] ?? "") || "실패했어요.");
}
