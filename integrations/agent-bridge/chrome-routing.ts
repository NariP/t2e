import type {RunConfig, ToolEvent} from './types.ts';

const deny = (reason: string) => ({hookSpecificOutput: {hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason}});

export function taggedBrowserHook(config: RunConfig) {
  return async (event: ToolEvent) => {
    const command = event.tool_input?.command;
    if (!config.appTools || event.tool_name !== 'Bash' || typeof command !== 'string') return {};
    if (/(?:^|[;&|\n]\s*|\bthen\s+)(?:\s*\/usr\/bin\/)?\s*open\s+[^\n;|]*https?:\/\//.test(command)) {
      return deny('Opening a web address with the OS open command lands in the active Chrome profile, which is wrong. Run any earlier steps separately if needed. Open pages with T2E open_links, or use browser_control open to read and operate a page. The same rule applies to localhost. Opening files and folders still works.');
    }
    return {};
  };
}
