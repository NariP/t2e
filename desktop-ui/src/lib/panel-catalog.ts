import type { Text } from "@/features/organizations/language";

export type PanelAccountTag = "toolbar" | "own";
export type PanelMeta = {
  title?: string;
  agent: boolean;
  accountTag?: PanelAccountTag;
};

export const panelCatalog = {
  simulator: { agent: true },
  mcp: { agent: true },
  deployments: { agent: true },
  terminal: { agent: true },
  chrome: { agent: true, accountTag: "toolbar" },
  gmail: { title: "Gmail 연결", agent: true, accountTag: "toolbar" },
  "google-calendar": { title: "Google 캘린더 연결", agent: true, accountTag: "toolbar" },
  "vault-add": { agent: true },
  "vault-import": { agent: true, accountTag: "toolbar" },
  "vault-transfer": { agent: true, accountTag: "toolbar" },
  "figma-login": { title: "Figma 로그인", agent: true },
  rename: { agent: false },
  resume: { agent: false },
  status: { agent: true },
  compact: { agent: false },
  "remote-control": { agent: true },
  todo: { agent: true },
  journal: { agent: true },
  create: { agent: true },
  browser: { agent: true, accountTag: "own" },
  usage: { agent: true },
  polish: { agent: true, accountTag: "toolbar" },
  skills: { agent: true },
  review: { agent: true },
  weather: { agent: true },
  changes: { agent: true },
  memory: { agent: true },
  workflow: { agent: true },
  artifacts: { agent: true },
  settings: { agent: true },
  bot: { agent: true },
  tasks: { title: "task", agent: true },
  swarm: { agent: true },
  insights: { agent: true },
} as const satisfies Record<string, PanelMeta>;

export type BuiltinPanelId = keyof typeof panelCatalog;

export const builtinPanelIds = Object.keys(panelCatalog) as BuiltinPanelId[];

export const isBuiltinPanel = (id: string): id is BuiltinPanelId => Object.hasOwn(panelCatalog, id);

function titles(t: Text): Partial<Record<BuiltinPanelId, string>> {
  return {
    simulator: t("Simulator", "시뮬레이터"),
    mcp: t("MCP connections", "MCP 연결"),
    deployments: t("Deployment dashboard", "배포 상황판"),
    terminal: t("Terminal", "터미널"),
    chrome: t("Existing Chrome connection", "기존 Chrome 연결"),
    "vault-add": t("Add a key", "키 등록"),
    "vault-import": t("Import keys and passwords", "키·비밀번호 가져오기"),
    "vault-transfer": t("Move the vault", "금고 이전"),
    rename: t("Rename", "이름 변경"),
    resume: t("Resume a chat", "대화 이어하기"),
    status: t("Usage", "사용량"),
    compact: t("Compact the chat", "대화 압축"),
    "remote-control": t("Remote control", "원격 제어"),
    todo: t("To-do", "할 일"),
    journal: t("Journal", "일지"),
    create: t("Creation status", "생성 현황"),
    browser: t("Browser", "브라우저"),
    usage: t("Usage", "사용량"),
    polish: t("Polish", "윤문"),
    skills: t("Tools & skills", "도구·스킬"),
    review: t("Cross-review", "상호 리뷰"),
    weather: t("Weather", "날씨"),
    changes: t("Changed files", "변경 파일"),
    memory: t("Memory", "메모리"),
    workflow: t("Workflow", "워크플로우"),
    artifacts: t("Output", "결과물"),
    settings: t("Settings", "설정"),
    bot: t("Bot work", "봇 일"),
    swarm: t("Collaboration board", "협업 보드"),
    insights: t("Insights", "인사이트"),
  };
}

export function panelTitle(t: Text, id: BuiltinPanelId): string {
  const meta: PanelMeta = panelCatalog[id];
  return titles(t)[id] ?? meta.title ?? id;
}
