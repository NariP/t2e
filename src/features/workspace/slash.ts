export const slashCommands = [
  { name: "simulator", en: "Device simulator", ko: "시뮬레이터" },
  { name: "mcp", en: "MCP connections", ko: "MCP 연결" },
  { name: "deployments", en: "Deployments", ko: "배포 상황판" },
  { name: "terminal", en: "Project terminal", ko: "터미널" },
  { name: "chrome", en: "Chrome profiles", ko: "기존 Chrome 연결" },
  { name: "gmail", en: "Gmail connector", ko: "Gmail 연결" },
  { name: "key", en: "Add API key", ko: "키 등록" },
  { name: "rename", en: "Rename conversation", ko: "이름 변경" },
  { name: "resume", en: "Resume conversation", ko: "대화 이어하기" },
  { name: "status", en: "Subscription usage", ko: "사용량" },
  { name: "compact", en: "Compact conversation", ko: "대화 압축" },
  { name: "remote-control", en: "Remote devices", ko: "원격 제어" },
  { name: "browser", en: "Browser", ko: "브라우저" },
  { name: "usage", en: "AI usage", ko: "사용량" },
  { name: "memory", en: "Project memory", ko: "메모리" },
  { name: "changes", en: "Git changes", ko: "변경 파일" },
  { name: "artifacts", en: "Project outputs", ko: "결과물" },
  { name: "review", en: "Cross-runner review", ko: "상호 리뷰" },
  { name: "skills", en: "Installed skills", ko: "스킬" },
  { name: "agents", en: "Execution queue", ko: "실행 현황" },
  { name: "media", en: "Media library", ko: "소재" },
  { name: "polish", en: "Polish writing", ko: "윤문" },
  { name: "weather", en: "Weather", ko: "날씨" },
  { name: "youtube", en: "YouTube player", ko: "유튜브" },
  { name: "settings", en: "App settings", ko: "설정" },
  { name: "projects", en: "Projects", ko: "프로젝트" },
  { name: "todo", en: "Tasks", ko: "할 일" },
  { name: "journal", en: "Journal", ko: "일지" },
  { name: "create", en: "Create media", ko: "생성 요청" },
  { name: "connectors", en: "Connectors", ko: "커넥터" },
  { name: "routines", en: "Recurring routines", ko: "루틴" },
  { name: "inbox", en: "Inbox", ko: "알림함" },
  { name: "new", en: "New conversation", ko: "새 대화" },
  { name: "model", en: "Model", ko: "모델" },
  { name: "effort", en: "Reasoning effort", ko: "에포트" },
  { name: "attach", en: "Attach files", ko: "파일 첨부" },
  { name: "help", en: "Show all commands", ko: "명령어 안내" },
  { name: "storage", en: "Storage", ko: "저장 공간" },
] as const;
export type SlashName = (typeof slashCommands)[number]["name"];
export function recognizedSlash(input: string) {
  return slashCommands.find((item) => input.trim().toLowerCase() === `/${item.name}`);
}
export function filterSlash(input: string) {
  const q = input.trim().toLowerCase().slice(1);
  return slashCommands.filter(
    (item) => item.name.includes(q) || item.ko.includes(q) || item.en.toLowerCase().includes(q),
  );
}
