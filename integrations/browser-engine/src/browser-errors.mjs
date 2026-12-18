import { ValueError } from "./runtime.mjs";

const CATEGORIES = [
  [
    /Another debugger|already attached/i,
    "debugger_busy",
    "탭의 제어 연결이 이미 사용 중이에요. 기존 연결을 재사용해야 해요.",
  ],
  [
    /Unknown CDP session|Session closed|Target closed|not attached|No session/i,
    "stale_target",
    "탭의 이전 제어 연결이 종료됐어요. 같은 탭의 연결을 다시 확인하세요.",
  ],
  [
    /Created tab target is not available/i,
    "target_pending",
    "탭은 만들어졌지만 연결 준비가 끝나지 않았어요. 탭 목록에서 확인하고 재사용하세요.",
  ],
  [
    /Execution context was destroyed|Cannot find context/i,
    "document_changed",
    "페이지가 이동하며 이전 화면 정보가 사라졌어요. 같은 탭을 다시 읽으세요.",
  ],
  [
    /net::ERR_[A-Z_]+/i,
    "navigation_failed",
    "페이지 이동이 실패했어요. 탭의 현재 주소와 로딩 상태를 확인하세요.",
  ],
  [
    /Timeout|timed out/i,
    "page_timeout",
    "페이지 응답 시간이 지났어요. 읽기 실패 시 같은 탭을 확인하거나 허용된 새로고침을 사용하세요.",
  ],
  [
    /Unsupported browser|wasn.t found|not supported/i,
    "unsupported_command",
    "확장이 이 브라우저 명령을 지원하지 않아요.",
  ],
];

export function safeBrowserError(error) {
  if (error instanceof ValueError) return String(error.message).slice(0, 500);
  const text = String(error?.message ?? error);
  const method = text.match(/(?:Protocol error \()?([A-Z][A-Za-z]+\.[A-Za-z]+)(?:\)|:)/);
  const operation = method ? method[1] : error?.name || error?.constructor?.name || "Error";
  for (const [pattern, code, message] of CATEGORIES) {
    if (pattern.test(text))
      return `${code} (${operation}): ${message} 변경 요청은 결과 확인 전 반복하지 마세요.`;
  }
  return `browser_operation_failed (${operation}): 브라우저 명령을 완료하지 못했어요. 페이지 읽기와 연결 상태를 구분해 확인하고, 변경 요청은 반복하지 마세요.`;
}
