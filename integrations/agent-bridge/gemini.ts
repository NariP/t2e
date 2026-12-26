import {randomUUID} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import type {BridgeEvent, Emit, Finish, RunConfig} from './types.ts';
import {text as t} from './language.ts';
const run = promisify(execFile);

type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';
interface AgyUsage { input_tokens?: number; output_tokens?: number; cache_read_tokens?: number; thinking_tokens?: number }
interface AgyResult { status?: string; response?: string; error?: string; usage?: AgyUsage }
export interface GeminiState { model?: string | null; effort?: string | null; step?: unknown; id?: string; text?: string; replied?: boolean; result?: AgyResult; context?: {usedTokens: number | null; windowTokens: null; source: string} }
export interface GeminiModel { id: string; name: string; efforts: string[]; description: string }
export interface UsageRow { group: string; window: string; remainingPercent: number; resetsAt: string | null }
interface LimitWindow { usedPercent: number; windowDurationMins: number; resetsAt: number | null }
interface LimitBucket { limitName: string; primary: LimitWindow | null; secondary: LimitWindow | null }
interface RunDeps { config: RunConfig; emit: Emit; finish: Finish; env: NodeJS.ProcessEnv }

export function geminiArgs(config: RunConfig, prompt: string, {tools = false, commands = []}: {tools?: boolean; commands?: string[]} = {}): string[] {
  const args = ['-p', prompt, '--output-format', 'stream-json'];
  const allow = [...(tools ? ['mcp(t2e/*)'] : []), ...commands.map(command => `command(${command})`)];
  if (allow.length) args.push('--settings', JSON.stringify({permissions: {allow}}));
  for (const dir of config.workDirs ?? []) args.push('--add-dir', dir);
  if (config.resume) args.push('--conversation', config.resume);
  const effort = config.effort && !['default', 'auto'].includes(config.effort) ? config.effort : '';
  if (config.model) args.push('--model', effort && !/-(low|medium|high|xhigh|max)$/.test(config.model) ? `${config.model}-${effort}` : config.model);
  else if (effort) args.push('--effort', effort);
  if (config.readOnly) args.push('--mode', 'plan');
  else if (config.permissionMode === 'bypass' && !config.overlay) args.push('--dangerously-skip-permissions');
  else if (config.overlay) args.push('--mode', 'auto');
  else if (config.permissionMode === 'guarded') args.push('--mode', 'auto');
  return args;
}

export function splitSlug(slug: string): [family: string, effort: Effort | null] {
  const m = /^(.*)-(low|medium|high|xhigh|max)$/.exec(slug);
  return m ? [m[1], m[2] as Effort] : [slug, null];
}

export function geminiEvents(line: string, state: GeminiState): BridgeEvent[] {
  let e: any; try { e = JSON.parse(line); } catch { return []; }
  const out: BridgeEvent[] = [];
  if (e.event === 'init') {
    out.push({type: 'session', id: e.conversation_id});
    const [model, effort] = splitSlug(e.init?.model || state.model || 'default');
    out.push({type: 'configuration', model, effort: effort || state.effort || 'default'});
  } else if (e.event === 'step_update') {
    const s = e.step_update || {};
    if (s.step_type === 'agent_response' && typeof s.text_delta === 'string') {
      const key = s.step_index;
      if (state.step !== key) { state.step = key; state.id = randomUUID(); state.text = ''; }
      state.text = (state.text ?? '') + s.text_delta;
      if (state.text.trim()) { state.replied = true; out.push({type: 'message', id: state.id, text: state.text}); }
    } else if (s.step_type === 'tool' && s.state === 'ACTIVE') {
      const p = s.tool_info?.parameters || {};
      out.push({type: 'activity', text: s.tool_name || s.tool_info?.name || t('Tool', '도구'), detail: JSON.stringify(p.CommandLine ? {command: p.CommandLine} : p).slice(0, 2000)});
    } else if (s.step_type === 'tool' && s.state === 'DONE' && s.tool_info?.error) {
      out.push({type: 'activity', text: t('Tool error', '도구 오류'), detail: String(s.tool_info.error.message || '').slice(0, 500)});
    }
    if (s.usage && s.step_type === 'agent_response') { const data = usage(s.usage); state.context = data.context; out.push({type: 'usage', data}); }
  } else if (e.event === 'result') {
    const r = e.result || {};
    state.result = r;
    if (r.usage) out.push({type: 'usage', data: {...usage(r.usage), context: state.context ?? {usedTokens: null, windowTokens: null, source: 'last-request'}}});
    if (r.status === 'SUCCESS' && r.response && !state.replied) out.push({type: 'result', text: r.response});
  }
  return out;
}
const usage = (u: AgyUsage) => ({context: {usedTokens: (u.input_tokens || 0) + (u.cache_read_tokens || 0), windowTokens: null, source: 'last-request'},
  inputTokens: (u.input_tokens || 0) + (u.cache_read_tokens || 0), outputTokens: u.output_tokens || 0, cachedInputTokens: u.cache_read_tokens || 0, reasoningOutputTokens: u.thinking_tokens || 0});

export const commandDenied = (text: string): boolean => /"command" permission[\s\S]*auto-denied/i.test(text);
export const deniedTool = (text: string): string | undefined => /"(\w+)" permission[\s\S]*auto-denied/i.exec(text)?.[1];
export const softDenied = (text: string): boolean => /denied|requires approval|permission|not allowed/i.test(text);

export function parseModels(text: string): GeminiModel[] {
  const byFamily = new Map<string, GeminiModel>();
  for (const line of text.split('\n')) {
    const [slug, name] = line.split('\t').map(v => v?.trim());
    if (!slug || !name || /\s/.test(slug)) continue;
    const [family, effort] = splitSlug(slug);
    if (!byFamily.has(family)) byFamily.set(family, {id: family, name: name.replace(/\s*\((Low|Medium|High|XHigh|Max)\)$/, ''), efforts: [], description: ''});
    if (effort) byFamily.get(family)!.efforts.push(effort);
  }
  const order = ['low', 'medium', 'high', 'xhigh', 'max'];
  return [...byFamily.values()].map(m => ({...m, efforts: m.efforts.sort((a, b) => order.indexOf(a) - order.indexOf(b))}));
}
export function parseUsage(text: string): UsageRow[] {
  return text.split('\n').map(l => l.split('\t').map(v => v.trim())).filter(c => c.length >= 4 && /%$/.test(c[2]))
    .map(([group, window, remaining, resetsAt]) => ({group, window, remainingPercent: Number(remaining.replace('%', '')), resetsAt: resetsAt.startsWith('1970') ? null : resetsAt}));
}
export function usageLimits(rows: UsageRow[]): {rateLimitsByLimitId: Record<string, LimitBucket>} {
  const byGroup: Record<string, LimitBucket> = {};
  for (const r of rows) {
    const week = /week/i.test(r.window), five = /five hour|5 ?h/i.test(r.window);
    if (!week && !five) continue;
    const bucket = byGroup[r.group] ||= {limitName: r.group, primary: null, secondary: null};
    bucket[week ? 'secondary' : 'primary'] = {usedPercent: 100 - r.remainingPercent, windowDurationMins: week ? 10080 : 300,
      resetsAt: r.resetsAt ? Math.floor(Date.parse(r.resetsAt) / 1000) : null};
  }
  return {rateLimitsByLimitId: byGroup};
}
export async function geminiInfo({config, emit, finish, env}: RunDeps): Promise<void> {
  if (!config.agyPath) throw new Error(t("Couldn't find the Gemini runner (agy).", 'Gemini 실행기(agy)를 찾지 못했어요.'));
  const agy = config.agyPath;
  const out = async (...args: string[]) => (await run(agy, args, {env, timeout: 30000, maxBuffer: 4 * 1024 * 1024})).stdout;
  if (config.catalog) emit({type: 'catalog', models: parseModels(await out('models'))});
  else if (config.limits) emit({type: 'limits', data: usageLimits(parseUsage(await out('usage')))});
  else emit({type: 'capabilities', data: {provider: 'gemini', fetchedAt: new Date().toISOString(), commands: [], agents: [], servers: [], note: t('Gemini (agy) runs one turn at a time without a screen. It uses T2E tools like Claude and Codex, and skips and reports other actions that need approval.', 'Gemini(agy)는 화면 없이 한 턴씩 돌아요. 티투이 도구는 Claude·Codex와 같이 쓰고, 그 밖에 승인이 필요한 동작은 건너뛰고 알려 줘요.')}});
  finish('completed');
}
