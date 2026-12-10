export const panelNames = {
  simulator: ["Simulator", "시뮬레이터"],
  mcp: ["MCP connections", "MCP 연결"],
  deployments: ["Deployments", "배포 상황판"],
  terminal: ["Terminal", "터미널"],
  chrome: ["Chrome connection", "Chrome 연결"],
  gmail: ["Gmail", "Gmail"],
  "google-calendar": ["Google Calendar", "Google 캘린더"],
  "vault-add": ["Add credential", "키 등록"],
  rename: ["Rename conversation", "이름 변경"],
  resume: ["Resume conversation", "대화 이어하기"],
  status: ["Usage status", "사용 상태"],
  compact: ["Compact conversation", "대화 압축"],
  "remote-control": ["Remote devices", "원격 기기"],
  todo: ["To-dos", "할 일"],
  journal: ["Journal", "일지"],
  create: ["Create material", "소재 만들기"],
  browser: ["Browser", "브라우저"],
  usage: ["Usage", "사용량"],
  agents: ["Execution queue", "실행 대기열"],
  media: ["Media library", "소재 뷰어"],
  polish: ["Polish writing", "윤문"],
  skills: ["Installed skills", "설치한 스킬"],
  review: ["Mutual review", "상호 리뷰"],
  weather: ["Weather", "날씨"],
  youtube: ["YouTube", "YouTube"],
  changes: ["Changed files", "변경 파일"],
  memory: ["Project memory", "프로젝트 메모리"],
  artifacts: ["Project outputs", "프로젝트 결과물"],
  settings: ["Settings", "설정"],
  bot: ["Bot settings", "봇 설정"],
  tasks: ["Project tasks", "프로젝트 작업"],
  storage: ["Storage", "저장 공간"],
} as const;
export type PanelId = keyof typeof panelNames;
export const panelIds = Object.keys(panelNames) as PanelId[];
export function isPanel(value: unknown): value is PanelId {
  return typeof value === "string" && Object.hasOwn(panelNames, value);
}
export type Tabs = { tabs: PanelId[]; active: PanelId | null };
export function restore(value: unknown): Tabs {
  if (!value || typeof value !== "object" || !("tabs" in value) || !Array.isArray(value.tabs))
    return { tabs: [], active: null };
  const tabs = [...new Set(value.tabs.filter(isPanel))];
  return {
    tabs,
    active:
      "active" in value && isPanel(value.active) && tabs.includes(value.active)
        ? value.active
        : (tabs.at(-1) ?? null),
  };
}
export function activate(state: Tabs, id: PanelId): Tabs {
  return { tabs: state.tabs.includes(id) ? state.tabs : [...state.tabs, id], active: id };
}
export function closeTab(state: Tabs, id: PanelId): Tabs {
  const at = state.tabs.indexOf(id);
  const tabs = state.tabs.filter((v) => v !== id);
  return {
    tabs,
    active: state.active === id ? (tabs[Math.min(at, tabs.length - 1)] ?? null) : state.active,
  };
}
