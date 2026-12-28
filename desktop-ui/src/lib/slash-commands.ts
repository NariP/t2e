import type { Text } from "@/features/organizations/language";
import type { AddonSlash } from "../features/addons/model";
import { panelTitle } from "./panel-catalog.ts";
import { terms } from "./recognition.ts";
import { currentText } from "./translation.ts";

export const STORAGE_REQUEST = (t: Text) =>
  t(
    "Check storage by type. When I choose what to clean up, show me a preview card and keep everything until I approve it on the card.",
    "저장 공간을 유형별로 확인해 줘. 정리할 항목을 고르면 미리보기 카드로 보여 주고, 내가 카드에서 승인하기 전에는 아무것도 지우지 마.",
  );
export const MEMORY_RESET_REQUEST = (t: Text) =>
  t(
    "Preview this bot's memory with bot_memory_reset using dryRun: true. Show the one-time items to delete and the permanent rules to keep. Run smart_clean only after I confirm.",
    "이 봇의 기억을 bot_memory_reset 도구로 먼저 dryRun: true 미리보기해 줘. 지울 일회성 항목과 남길 영구 원칙을 보여 준 뒤 내가 확인하면 스마트 세척(smart_clean)을 실행해 줘.",
  );
const mail = { name: "gmail", panel: "gmail", provider: "Google" } as const;
export const slashCommands = [
  { name: "simulator", panel: "simulator" },
  { name: "mcp", panel: "mcp" },
  { name: "deployments", panel: "deployments" },
  { name: "terminal", panel: "terminal" },
  { name: "chrome", panel: "chrome" },
  mail,
  { name: "key", panel: "vault-add" },
  { name: "rename", panel: "rename" },
  { name: "resume", panel: "resume" },
  { name: "status", panel: "usage" },
  { name: "compact", panel: "compact" },
  { name: "remote-control", panel: "remote-control" },
  { name: "browser", panel: "browser" },
  { name: "usage", panel: "usage" },
  { name: "memory", panel: "memory" },
  { name: "changes", panel: "changes" },
  { name: "workflow", panel: "workflow" },
  { name: "artifacts", panel: "artifacts" },
  { name: "board", panel: "swarm" },
  { name: "review", panel: "review" },
  { name: "skills", panel: "skills" },
  { name: "insights", panel: "insights" },
  { name: "weather", panel: "weather" },
  { name: "settings", panel: "settings" },
  { name: "projects", page: "projects" },
  { name: "todo", panel: "todo" },
  { name: "journal", panel: "journal" },
  { name: "create", panel: "create" },
  { name: "connectors", page: "connectors" },
  { name: "routines", page: "routines" },
  { name: "inbox", page: "inbox" },
  {
    name: "storage",
    get prompt() {
      return STORAGE_REQUEST(currentText());
    },
  },
  {
    name: "memory-reset",
    get prompt() {
      return MEMORY_RESET_REQUEST(currentText());
    },
  },
  { name: "new", action: "new" },
  { name: "model", action: "model" },
  { name: "effort", action: "model" },
  { name: "attach", action: "attach" },
  { name: "help", action: "help" },
] as const;
type BuiltinSlash = (typeof slashCommands)[number];
type SlashCopy = { label?: string; description?: string };
function copies(t: Text): Partial<Record<BuiltinSlash["name"], SlashCopy>> {
  return {
    simulator: {
      label: t("Simulator", "시뮬레이터"),
      description: t(
        "Control iOS and Android devices and hand off to an agent",
        "iOS·Android 기기 조작과 에이전트 인계",
      ),
    },
    mcp: {
      label: t("MCP connections", "MCP 연결"),
      description: t(
        "Check and sign in to Claude Code connections",
        "Claude Code 연결 확인·로그인",
      ),
    },
    [mail.name]: {
      label: panelTitle(t, mail.panel),
      description: t(
        "Connect {provider} sign-in to read mail",
        "{provider} 로그인으로 메일 읽기 연결",
        { provider: mail.provider },
      ),
    },
    deployments: {
      description: t("{services} deployments and server status", "{services} 배포와 서버 상태", {
        services: t("GCP, Vercel and Oracle", "GCP·Vercel·Oracle"),
      }),
      label: t("Deployment dashboard", "배포 대시보드"),
    },
    terminal: {
      label: t("Terminal", "터미널"),
      description: t("Open the project terminal", "프로젝트 터미널 열기"),
    },
    chrome: {
      label: t("Existing Chrome connection", "기존 Chrome 연결"),
      description: t(
        "Set up the existing Chrome profile for the project tag",
        "프로젝트 태그의 기존 Chrome 프로필 설정",
      ),
    },
    key: {
      label: t("Add a key", "키 등록"),
      description: t(
        "Save a key in the vault without showing it in the chat",
        "대화에 노출 없이 금고에 키 저장",
      ),
    },
    rename: {
      label: t("Rename", "이름 변경"),
      description: t("Rename the chat", "대화 이름 변경"),
    },
    resume: {
      label: t("Resume a chat", "대화 이어하기"),
      description: t("Choose a saved chat", "저장된 대화 선택"),
    },
    status: {
      label: t("Usage", "사용량"),
      description: t(
        "Check subscription limits and token usage",
        "구독 사용 한도와 토큰 사용량 확인",
      ),
    },
    compact: {
      label: t("Compact the chat", "대화 압축"),
      description: t("Run the runner's own context compaction", "실행기의 원래 컨텍스트 압축 실행"),
    },
    "remote-control": {
      label: t("Remote control", "원격 제어"),
      description: t(
        "Continue the current T2E chat on your phone",
        "휴대폰에서 현재 티투이 대화 이어가기",
      ),
    },
    browser: {
      label: t("Browser", "브라우저"),
      description: t("Open the browser panel", "브라우저 패널 열기"),
    },
    usage: { label: t("Usage", "사용량"), description: t("Check AI usage", "AI 사용량 확인") },
    memory: {
      label: t("Memory", "메모리"),
      description: t("View project memory", "프로젝트 메모리 보기"),
    },
    changes: {
      label: t("Changed files", "변경 파일"),
      description: t("View project changes", "프로젝트 변경 사항 보기"),
    },
    workflow: {
      label: t("Workflow", "워크플로우"),
      description: t(
        "View saved workflows and their run status",
        "저장한 워크플로우와 실행 상태 보기",
      ),
    },
    artifacts: {
      label: t("Output", "결과물"),
      description: t("See the files you made in one place", "생성한 파일 모아 보기"),
    },
    board: {
      label: t("Collaboration board", "협업 보드"),
      description: t(
        "Check project task claims, completions and handoff mentions. In a bot chat, the bot's work board",
        "프로젝트 태스크 점유·완료와 인계 멘션 확인. 봇 대화에서는 봇의 작업 보드",
      ),
    },
    review: {
      label: t("Cross-review", "상호 리뷰"),
      description: t("Claude·Codex·Gemini review tools", "Claude·Codex·Gemini 리뷰 도구"),
    },
    skills: {
      label: t("Skills", "스킬"),
      description: t("Manage global and project skills", "전역·프로젝트 스킬 관리"),
    },
    insights: {
      label: t("Insights", "인사이트"),
      description: t(
        "Analyze local sessions, tokens and cache hit rate",
        "로컬 세션·토큰·캐시 히트율 분석",
      ),
    },
    weather: { label: t("Weather", "날씨"), description: t("Check the weather", "날씨 확인") },
    settings: { label: t("Settings", "설정"), description: t("Open app settings", "앱 설정 열기") },
    projects: {
      label: t("Projects", "프로젝트"),
      description: t("Go to the project list", "프로젝트 목록으로 이동"),
    },
    todo: {
      label: t("To-do", "할 일"),
      description: t("Record and manage to-dos", "할 일 기록·관리"),
    },
    journal: {
      label: t("Journal", "일지"),
      description: t("Record the project work journal", "프로젝트 작업 일지 기록"),
    },
    create: {
      label: t("Creation status", "생성 현황"),
      description: t(
        "See work in progress and finished results",
        "진행 중인 작업과 완성된 결과 보기",
      ),
    },
    connectors: {
      label: t("Connectors", "커넥터"),
      description: t("Connected services and tools", "연결한 서비스와 도구"),
    },
    routines: {
      label: t("Routines", "루틴"),
      description: t("Manage scheduled and repeating tasks", "예약·반복 작업 관리"),
    },
    inbox: {
      label: t("Inbox", "알림함"),
      description: t("Check all notifications", "통합 알림 확인"),
    },
    storage: {
      label: t("Storage", "저장 공간"),
      description: t(
        "Check space in this chat and clean up only what you choose",
        "이 대화에서 용량을 확인하고 고른 것만 정리",
      ),
    },
    "memory-reset": {
      label: t("Memory cleanup", "기억 세척"),
      description: t(
        "Preview bot memory, then smart-clean or reset it",
        "봇 기억 미리보기와 스마트 세척·초기화",
      ),
    },
    new: {
      label: t("New chat", "새 대화"),
      description: t("Open the new session panel", "새 세션 패널 열기"),
    },
    model: {
      label: t("Model", "모델"),
      description: t("Open the model picker", "모델 선택 창 열기"),
    },
    effort: {
      label: t("Effort", "에포트"),
      description: t("Open the reasoning effort picker", "추론 강도 선택 창 열기"),
    },
    attach: {
      label: t("Attach a file", "파일 첨부"),
      description: t("Open the file picker", "파일 선택 창 열기"),
    },
    help: {
      label: t("Command guide", "명령어 안내"),
      description: t("List of supported commands", "지원하는 명령어 목록"),
    },
  };
}
export type ListedSlash = (BuiltinSlash & { label: string; description: string }) | AddonSlash;
export function listedSlashCommands(t: Text) {
  const known = copies(t);
  return slashCommands.map((command) => {
    const copy = known[command.name] ?? {};

    return {
      ...command,
      label: copy.label ?? command.name,
      description: copy.description ?? "",
    };
  });
}
export type SlashCommand = BuiltinSlash | AddonSlash;
export function slashRequest(text: string) {
  const command = matchSlash(text);
  return command && "prompt" in command ? command.prompt : null;
}
export function matchSlash(text: string, extra: readonly AddonSlash[] = []) {
  const value = text.trim();
  if (!value.startsWith("/")) return null;
  const name = value.toLowerCase();
  return (
    slashCommands.find((c) => `/${c.name}` === name) ||
    extra.find((c) => `/${c.name}` === name) ||
    undefined
  );
}
export function filterSlash(
  text: string,
  t: Text,
  extra: readonly AddonSlash[] = [],
): ListedSlash[] {
  const q = text.trim().slice(1).toLowerCase();
  return [...listedSlashCommands(t), ...extra].filter(
    (c) => c.name.includes(q) || c.label.includes(q) || c.description.includes(q),
  );
}

const prefixes = terms("key_prefixes");
const nouns = terms("key_nouns");
const verbs = terms("key_verbs");
const keyFirst = new RegExp(String.raw`^(?:${prefixes}\s*)*${nouns}\s*${verbs}`, "u");
const verbFirst = new RegExp(
  String.raw`^${terms("key_verbs", "en")}\s+(?:${terms("key_prefixes")}\s+)*${terms("key_nouns", "en")}`,
  "iu",
);
const weather = terms("weather");
const weatherRequest = new RegExp(
  `^${weather}|${weather}.*${terms("show")}|^${terms("show", "en")} .*${terms("weather", "en")}`,
  "iu",
);

export function asksForKey(text: string) {
  return text.length < 120 && (keyFirst.test(text.trim()) || verbFirst.test(text.trim()));
}
export function asksForWeather(text: string) {
  return weatherRequest.test(text.trim());
}
