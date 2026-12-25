import type {RunConfig, ToolEvent} from './types.ts';

const deny = (reason: string) => ({hookSpecificOutput: {hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason}});

export function taggedBrowserHook(config: RunConfig) {
  return async (event: ToolEvent) => {
    const command = event.tool_input?.command;
    if (!config.appTools || event.tool_name !== 'Bash' || typeof command !== 'string') return {};
    if (/(?:^|[;&|\n]\s*|\bthen\s+)(?:\s*\/usr\/bin\/)?\s*open\s+[^\n;|]*https?:\/\//.test(command)) {
      return deny(`웹 주소를 OS open으로 열면 활성 Chrome 프로필로 잘못 열려요. 앞의 작업은 필요한 경우 별도로 실행하고, T2E open_links로 열거나, 페이지를 읽고 조작하려면 browser_control의 open을 쓰세요. localhost도 같은 규칙입니다. 파일·폴더 열기는 그대로 사용할 수 있어요.`);
    }
    return {};
  };
}
