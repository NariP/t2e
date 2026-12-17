export type PanelAccountTag = "toolbar" | "own";
export type PanelMeta = {
  title: string;
  agent: boolean;
  accountTag?: PanelAccountTag;
};

export const panelCatalog = {
  simulator: { title: "시뮬레이터", agent: true },
  mcp: { title: "MCP 연결", agent: true },
  deployments: { title: "배포 상황판", agent: true },
  terminal: { title: "터미널", agent: true },
  chrome: { title: "기존 Chrome 연결", agent: true, accountTag: "toolbar" },
  gmail: { title: "Gmail 연결", agent: true, accountTag: "toolbar" },
  "google-calendar": { title: "Google 캘린더 연결", agent: true, accountTag: "toolbar" },
  "vault-add": { title: "키 등록", agent: true },
  "vault-import": { title: "키·비밀번호 가져오기", agent: true, accountTag: "toolbar" },
  "vault-transfer": { title: "금고 이전", agent: true, accountTag: "toolbar" },
  "figma-login": { title: "Figma 로그인", agent: true },
  rename: { title: "이름 변경", agent: false },
  resume: { title: "대화 이어하기", agent: false },
  status: { title: "사용량", agent: true },
  compact: { title: "대화 압축", agent: false },
  "remote-control": { title: "원격 제어", agent: true },
  todo: { title: "할 일", agent: true },
  journal: { title: "일지", agent: true },
  create: { title: "생성 현황", agent: true },
  browser: { title: "브라우저", agent: true, accountTag: "own" },
  usage: { title: "사용량", agent: true },
  agents: { title: "실행 현황", agent: true },
  media: { title: "소재 뷰어", agent: true },
  polish: { title: "윤문", agent: true, accountTag: "toolbar" },
  skills: { title: "도구·스킬", agent: true },
  review: { title: "상호 리뷰", agent: true },
  weather: { title: "날씨", agent: true },
  changes: { title: "변경 파일", agent: true },
  memory: { title: "메모리", agent: true },
  workflow: { title: "워크플로우", agent: false },
  artifacts: { title: "결과물", agent: true },
  settings: { title: "설정", agent: true },
  bot: { title: "봇 일", agent: true },
  tasks: { title: "task", agent: true },
  swarm: { title: "협업 보드", agent: true },
  insights: { title: "인사이트", agent: true },
} as const satisfies Record<string, PanelMeta>;

export type BuiltinPanelId = keyof typeof panelCatalog;

export const builtinPanelIds = Object.keys(panelCatalog) as BuiltinPanelId[];

export const isBuiltinPanel = (id: string): id is BuiltinPanelId => Object.hasOwn(panelCatalog, id);

export const panelMeta = (id: BuiltinPanelId): PanelMeta => panelCatalog[id];
