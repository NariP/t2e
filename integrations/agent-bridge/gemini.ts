import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {randomUUID} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import type {BridgeEvent, Emit, Finish, OnStop, RunConfig} from './types.ts';
const run = promisify(execFile);

type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';
interface AgyUsage { input_tokens?: number; output_tokens?: number; cache_read_tokens?: number; thinking_tokens?: number }
interface AgyResult { status?: string; response?: string; error?: string; usage?: AgyUsage }
export interface GeminiState { model?: string | null; effort?: string | null; step?: unknown; id?: string; text?: string; result?: AgyResult; context?: {usedTokens: number | null; windowTokens: null; source: string} }
export interface GeminiModel { id: string; name: string; efforts: string[]; description: string }
export interface UsageRow { group: string; window: string; remainingPercent: number; resetsAt: string | null }
interface LimitWindow { usedPercent: number; windowDurationMins: number; resetsAt: number | null }
interface LimitBucket { limitName: string; primary: LimitWindow | null; secondary: LimitWindow | null }
interface RunDeps { config: RunConfig; emit: Emit; finish: Finish; env: NodeJS.ProcessEnv }

export function geminiArgs(config: RunConfig, prompt: string, {tools = false}: {tools?: boolean} = {}): string[] {
  const args = ['-p', prompt, '--output-format', 'stream-json'];
  if (tools) args.push('--settings', JSON.stringify({permissions: {allow: ['mcp(t2e/*)']}}));
  if (config.resume) args.push('--conversation', config.resume);
  const effort = config.effort && !['default', 'auto'].includes(config.effort) ? config.effort : '';
  if (config.model) args.push('--model', effort && !/-(low|medium|high|xhigh|max)$/.test(config.model) ? `${config.model}-${effort}` : config.model);
  else if (effort) args.push('--effort', effort);
  if (config.readOnly) args.push('--mode', 'plan');
  else if (config.permissionMode === 'bypass') args.push('--dangerously-skip-permissions');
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
      if (state.text.trim()) out.push({type: 'message', id: state.id, text: state.text});
    } else if (s.step_type === 'tool' && s.state === 'ACTIVE') {
      const p = s.tool_info?.parameters || {};
      out.push({type: 'activity', text: s.tool_name || s.tool_info?.name || '도구', detail: JSON.stringify(p.CommandLine ? {command: p.CommandLine} : p).slice(0, 2000)});
    } else if (s.step_type === 'tool' && s.state === 'DONE' && s.tool_info?.error) {
      out.push({type: 'activity', text: '도구 오류', detail: String(s.tool_info.error.message || '').slice(0, 500)});
    }
    if (s.usage && s.step_type === 'agent_response') { const data = usage(s.usage); state.context = data.context; out.push({type: 'usage', data}); }
  } else if (e.event === 'result') {
    const r = e.result || {};
    state.result = r;
    if (r.usage) out.push({type: 'usage', data: {...usage(r.usage), context: state.context ?? {usedTokens: null, windowTokens: null, source: 'last-request'}}});
    if (r.status === 'SUCCESS' && r.response) out.push({type: 'result', text: r.response});
  }
  return out;
}
const usage = (u: AgyUsage) => ({context: {usedTokens: (u.input_tokens || 0) + (u.cache_read_tokens || 0), windowTokens: null, source: 'last-request'},
  inputTokens: (u.input_tokens || 0) + (u.cache_read_tokens || 0), outputTokens: u.output_tokens || 0, cachedInputTokens: u.cache_read_tokens || 0, reasoningOutputTokens: u.thinking_tokens || 0});

export const softDenied = (text: string): boolean => /denied|requires approval|permission|not allowed/i.test(text);

export async function runGemini({config, emit, finish, env, prompt, onStop, tools = false, onClose = () => {}}: RunDeps & {prompt: string; onStop: OnStop; tools?: boolean; onClose?: () => void}): Promise<void> {
  if (!config.agyPath) throw new Error('Gemini 실행기(agy)를 찾지 못했어요. 터미널에서 agy를 설치하고 한 번 실행해 로그인해 주세요.');
  if (prompt.trim().startsWith('/')) throw new Error('Gemini의 /명령은 여기서 지원하지 않습니다.');
  emit({type: 'context_policy', revision: config.contextRevision, injectedChars: (config.contextUpdate || '').length});
  const child = spawn(config.agyPath, geminiArgs(config, prompt, {tools}), {cwd: config.cwd, env, stdio: ['ignore', 'pipe', 'pipe']});
  const state: GeminiState = {model: config.model, effort: config.effort};
  let stopped = false, errors = '';
  onStop(() => { stopped = true; child.kill('SIGINT'); setTimeout(() => child.kill(), 3000).unref(); }, () => child.kill());
  child.stderr.on('data', (d: Buffer) => {
    const text = String(d); errors = (errors + text).slice(-4000);
    emit({type: 'diagnostic', text: text.slice(-2000)});
    if (softDenied(text)) emit({type: 'activity', text: '승인이 필요한 동작을 건너뜀', detail: text.trim().slice(0, 500)});
  });
  createInterface({input: child.stdout}).on('line', line => { for (const event of geminiEvents(line, state)) emit(event); });
  child.on('error', e => finish('failed', e.message));
  child.on('close', code => {
    onClose();
    if (config.conversationHistory) emit({type: 'context_received'});
    const r = state.result;
    if (stopped || ['CANCELED', 'INTERRUPTED'].includes(r?.status ?? '')) return finish('stopped');
    if (r?.status === 'SUCCESS') return finish('completed');
    finish('failed', r?.error || errors.trim().split('\n').slice(-3).join('\n') || `Gemini 실행이 끝났어요 (코드 ${code}).`);
  });
}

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
  if (!config.agyPath) throw new Error('Gemini 실행기(agy)를 찾지 못했어요.');
  const agy = config.agyPath;
  const out = async (...args: string[]) => (await run(agy, args, {env, timeout: 30000, maxBuffer: 4 * 1024 * 1024})).stdout;
  if (config.catalog) emit({type: 'catalog', models: parseModels(await out('models'))});
  else if (config.limits) emit({type: 'limits', data: usageLimits(parseUsage(await out('usage')))});
  else emit({type: 'capabilities', data: {provider: 'gemini', fetchedAt: new Date().toISOString(), commands: [], agents: [], servers: [], note: 'Gemini(agy)는 화면 없이 한 턴씩 돌아요. 티투이 도구는 Claude·Codex와 같이 쓰고, 그 밖에 승인이 필요한 동작은 건너뛰고 알려 줘요.'}});
  finish('completed');
}
