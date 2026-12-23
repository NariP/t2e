import type { AddonSlash } from "../features/addons/model";

export const STORAGE_REQUEST =
  "저장 공간을 유형별로 확인해 줘. 정리할 항목을 고르면 미리보기 카드로 보여 주고, 내가 카드에서 승인하기 전에는 아무것도 지우지 마.";
export const MEMORY_RESET_REQUEST =
  "이 봇의 기억을 bot_memory_reset 도구로 먼저 dryRun: true 미리보기해 줘. 지울 일회성 항목과 남길 영구 원칙을 보여 준 뒤 내가 확인하면 스마트 세척(smart_clean)을 실행해 줘.";
export const slashCommands = [
  {
    name: "simulator",
    label: "시뮬레이터",
    description: "iOS·Android 기기 조작과 에이전트 인계",
    panel: "simulator",
  },
  { name: "mcp", label: "MCP 연결", description: "Claude Code 연결 확인·로그인", panel: "mcp" },
  {
    name: "deployments",
    label: "배포 상황판",
    description: "GCP·Vercel·Oracle 배포와 서버 상태",
    panel: "deployments",
  },
  { name: "terminal", label: "터미널", description: "프로젝트 터미널 열기", panel: "terminal" },
  {
    name: "chrome",
    label: "기존 Chrome 연결",
    description: "프로젝트 태그의 기존 Chrome 프로필 설정",
    panel: "chrome",
  },
  {
    name: "gmail",
    label: "Gmail 연결",
    description: "Google 로그인으로 메일 읽기 연결",
    panel: "gmail",
  },
  {
    name: "key",
    label: "키 등록",
    description: "대화에 노출 없이 금고에 키 저장",
    panel: "vault-add",
  },
  { name: "rename", label: "이름 변경", description: "대화 이름 변경", panel: "rename" },
  { name: "resume", label: "대화 이어하기", description: "저장된 대화 선택", panel: "resume" },
  {
    name: "status",
    label: "사용량",
    description: "구독 사용 한도와 토큰 사용량 확인",
    panel: "usage",
  },
  {
    name: "compact",
    label: "대화 압축",
    description: "실행기의 원래 컨텍스트 압축 실행",
    panel: "compact",
  },
  {
    name: "remote-control",
    label: "원격 제어",
    description: "휴대폰에서 현재 티투이 대화 이어가기",
    panel: "remote-control",
  },
  { name: "browser", label: "브라우저", description: "브라우저 패널 열기", panel: "browser" },
  { name: "usage", label: "사용량", description: "AI 사용량 확인", panel: "usage" },
  { name: "memory", label: "메모리", description: "프로젝트 메모리 보기", panel: "memory" },
  { name: "changes", label: "변경 파일", description: "프로젝트 변경 사항 보기", panel: "changes" },
  {
    name: "workflow",
    label: "워크플로우",
    description: "저장한 워크플로우와 실행 상태 보기",
    panel: "workflow",
  },
  { name: "artifacts", label: "결과물", description: "생성한 파일 모아 보기", panel: "artifacts" },
  {
    name: "board",
    label: "협업 보드",
    description: "프로젝트 태스크 점유·완료와 인계 멘션 확인. 봇 대화에서는 봇의 작업 보드",
    panel: "swarm",
  },
  {
    name: "review",
    label: "상호 리뷰",
    description: "Claude·Codex·Gemini 리뷰 도구",
    panel: "review",
  },
  { name: "skills", label: "스킬", description: "전역·프로젝트 스킬 관리", panel: "skills" },
  {
    name: "insights",
    label: "인사이트",
    description: "로컬 세션·토큰·캐시 히트율 분석",
    panel: "insights",
  },
  { name: "polish", label: "윤문", description: "글 다듬기", panel: "polish" },
  { name: "weather", label: "날씨", description: "날씨 확인", panel: "weather" },
  { name: "settings", label: "설정", description: "앱 설정 열기", panel: "settings" },
  { name: "projects", label: "프로젝트", description: "프로젝트 목록으로 이동", page: "projects" },
  { name: "todo", label: "할 일", description: "할 일 기록·관리", panel: "todo" },
  { name: "journal", label: "일지", description: "프로젝트 작업 일지 기록", panel: "journal" },
  {
    name: "create",
    label: "생성 현황",
    description: "진행 중인 작업과 완성된 결과 보기",
    panel: "create",
  },
  {
    name: "connectors",
    label: "커넥터",
    description: "연결한 서비스와 도구",
    page: "connectors",
  },
  { name: "routines", label: "루틴", description: "예약·반복 작업 관리", page: "routines" },
  { name: "inbox", label: "알림함", description: "통합 알림 확인", page: "inbox" },
  {
    name: "storage",
    label: "저장 공간",
    description: "이 대화에서 용량을 확인하고 고른 것만 정리",
    prompt: STORAGE_REQUEST,
  },
  {
    name: "memory-reset",
    label: "기억 세척",
    description: "봇 기억 미리보기와 스마트 세척·초기화",
    prompt: MEMORY_RESET_REQUEST,
  },
  { name: "new", label: "새 대화", description: "새 세션 패널 열기", action: "new" },
  { name: "model", label: "모델", description: "모델 선택 창 열기", action: "model" },
  { name: "effort", label: "에포트", description: "추론 강도 선택 창 열기", action: "model" },
  { name: "attach", label: "파일 첨부", description: "파일 선택 창 열기", action: "attach" },
  { name: "help", label: "명령어 안내", description: "지원하는 명령어 목록", action: "help" },
] as const;
export type SlashCommand = (typeof slashCommands)[number] | AddonSlash;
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
export function filterSlash(text: string, extra: readonly AddonSlash[] = []): SlashCommand[] {
  const q = text.trim().slice(1).toLowerCase();
  return [...slashCommands, ...extra].filter(
    (c) => c.name.includes(q) || c.label.includes(q) || c.description.includes(q),
  );
}
