import type {RunConfig} from './types.ts';

interface PreToolUseEvent { tool_name?: string; tool_input?: {command?: unknown} }

export function gitAccountHook(config: RunConfig) {
  return async (event: PreToolUseEvent) => {
    if (!config.appTools || event.tool_name !== 'Bash') return {};
    const command = event.tool_input?.command;
    if (typeof command !== 'string') return {};
    const direct = /(?:^|[;&|\n]\s*|\bthen\s+)\s*(?:[\w./-]+\/)?(?:gh\s|git\s+(?:-[^;\n]*?\s)?(?:push|pull|fetch|clone|ls-remote)\b)/.test(command);
    if (!direct) return {};
    return {hookSpecificOutput: {hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: '이 저장소에 지정된 Git 계정을 사용하세요. GitHub CLI는 "$T2E_GH", push/fetch/pull은 "$T2E_GIT"로 같은 인자를 실행하세요. 전역 로그인 변경이나 토큰 추출은 필요 없어요.'}};
  };
}
