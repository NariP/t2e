import {TAGS} from './orgs.ts';
const prefix = 'mcp__claude-in-chrome__';
const tags = new Set(TAGS);
import type {AskReply, RunConfig, ToolEvent} from './types.ts';

interface Binding { deviceId: string }
interface Routing {
  load: (tag: string) => Promise<{error?: string; value?: {binding?: Binding | null}}>;
  save: (org: string, deviceId: string) => Promise<{error?: string}>;
  confirm: (org: string, deviceId: string, listing: string) => Promise<AskReply>;
}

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

export function chromeRouting({load, save, confirm}: Routing) {
  let org: string | undefined, binding: Binding | null = null, selected: string | null = null, listing = '';
  let pending: {org: string; deviceId: string} | null = null;
  return {
    async scope(tag: string) {
      if (!tags.has(tag)) throw new Error('Chrome에 사용할 계정 태그를 지정하세요.');
      const next = await load(tag);
      if (next.error) throw new Error(next.error);
      org = tag; binding = next.value?.binding || null; selected = null;
      return {org, binding};
    },
    async before(event: ToolEvent) {
      if (!event.tool_name.startsWith(prefix)) return {};
      const name = event.tool_name.slice(prefix.length), args = event.tool_input || {};
      if (name === 'list_connected_browsers') return {};
      if (!org) return deny('먼저 T2E chrome_profile 도구에 사용할 org를 지정하세요.');
      if (name === 'switch_browser') {
        if(binding) return deny('저장된 계정 대신 다른 Chrome을 선택하려면 Chrome 패널에서 다음 작업의 프로필 선택을 초기화하세요.');
        selected=null; pending=null; listing='';
        return {};
      }
      if (name === 'select_browser') {
        selected = null; pending = null;
        if (binding && args.deviceId !== binding.deviceId) return deny(`이 계정 태그에 저장된 Chrome을 선택하세요: ${binding.deviceId}. 다른 계정은 chrome_profile로 명시적으로 전환하세요.`);
        if (!binding) {
          if (!listing) return deny('먼저 list_connected_browsers로 실제 연결된 Chrome 목록을 확인하세요.');
          if (typeof args.deviceId !== 'string' || !listing.includes(args.deviceId)) return deny('목록에서 확인한 deviceId만 선택할 수 있어요.');
          const answer = await confirm(org, args.deviceId, listing);
          if (!answer.allow) return deny('사용자가 이 Chrome 연결을 허용하지 않았습니다.');
        }
        pending = {org, deviceId: String(args.deviceId)};
        return {};
      }
      if (!selected || selected !== binding?.deviceId) return deny(binding ? `이 실행에서는 먼저 select_browser({deviceId:${JSON.stringify(binding.deviceId)}})를 호출하세요.` : 'list_connected_browsers로 목록을 확인하고 사용자가 지정한 Chrome을 select_browser로 선택하세요. 최초 선택은 티투이에서 확인합니다.');
      if (name === 'browser_batch' && (args.actions || []).some(a => /browser/.test(a.name) && ['switch_browser','select_browser','browser_batch'].includes(a.name))) return deny('브라우저 선택은 배치 밖에서 별도로 실행하세요.');
      return {};
    },
    async after(event: ToolEvent) {
      if (!event.tool_name.startsWith(prefix)) return {};
      const name = event.tool_name.slice(prefix.length);
      const response = event.tool_response;
      if (name === 'list_connected_browsers') listing = JSON.stringify(response).slice(0, 24000);
      if (name === 'select_browser') {
        const candidate = pending; pending = null;
        const text = JSON.stringify(response ?? '');
        if (!/selected|now using|connected to/i.test(text) || !candidate || candidate.org !== org || candidate.deviceId !== event.tool_input?.deviceId || !response || response.isError || response.error || /"isError"\s*:\s*true|"error"\s*:|failed|not connected|not found|timed out|unable|could not|cannot/i.test(text)) return {};
        if (!binding) {
          const saved = await save(org, candidate.deviceId);
          if (saved.error) return {hookSpecificOutput:{hookEventName:'PostToolUse',additionalContext:`Chrome 선택 저장 실패: ${saved.error}. 다시 조작하지 말고 사용자에게 알려 주세요.`}};
          binding = {deviceId: candidate.deviceId};
        }
        selected = candidate.deviceId;
      }
      return {};
    },
  };
}
