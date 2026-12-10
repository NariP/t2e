import {grant,classifyCodexRequest} from './risk.ts';
import type {Ask, RunConfig} from './types.ts';

export async function executionApproval(config: RunConfig, ask: Ask, method?: string, params?: unknown, title = '', details = ''): Promise<'accept' | 'decline'> {
  if (config.readOnly || config.botChat) return 'decline';
  if (config.permissionMode === 'bypass') return 'accept';
  if (config.permissionMode === 'guarded') {
    const risk = classifyCodexRequest(method || '', params || {}, config.cwd, {outward: true, allowed: config.allowActions});
    if (risk.risk === 'low') return 'accept';
    const answer = await ask('permission', title, JSON.stringify({reason: risk.reason, request: details}));
    if (answer.allow) grant(risk.ask);
    return answer.allow ? 'accept' : 'decline';
  }
  const answer = await ask('permission', title, details);
  return answer.allow ? 'accept' : 'decline';
}
