import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {geminiArgs, geminiEvents, geminiInfo, softDenied} from './gemini.ts';
import type {GeminiState} from './gemini.ts';
import {ensureGeminiProxy, startGeminiTools} from './gemini-tools.ts';
import {contextPrompt} from './context.ts';
import {attachmentText} from './attachments.ts';
import type {RunHost} from './run-host.ts';

export async function runGemini(host: RunHost) {
  const {emit, appTool, finish, fullContext, cleanEnv} = host;
  const config = host.config;
  const env = cleanEnv();
  if (config.catalog || config.limits || config.capabilities) return geminiInfo({config, emit, finish, env});
  const profileDir = config.runnerProfileDirs?.gemini ?? config.runnerProfileDir;
  const tools = config.appTools && !config.readOnly && ensureGeminiProxy({profileDir}) ? await startGeminiTools(appTool) : null;
  const context = fullContext();
  const prompt = attachmentText((config.resume || !context ? '' : context + '\n\n') + contextPrompt(config), config.attachments);
  if (!config.agyPath) throw new Error('Gemini 실행기(agy)를 찾지 못했어요. 터미널에서 agy를 설치하고 한 번 실행해 로그인해 주세요.');
  if (prompt.trim().startsWith('/')) throw new Error('Gemini의 /명령은 여기서 지원하지 않습니다.');
  emit({type: 'context_policy', revision: config.contextRevision, injectedChars: (config.contextUpdate || '').length});
  const child = spawn(config.agyPath, geminiArgs(config, prompt, {tools: !!tools}), {cwd: config.cwd, env: {...env, ...tools?.env}, stdio: ['ignore', 'pipe', 'pipe']});
  const state: GeminiState = {model: config.model, effort: config.effort};
  let stopped = false, errors = '';
  host.stopAgent = () => { stopped = true; child.kill('SIGINT'); setTimeout(() => child.kill(), 3000).unref(); };
  host.cleanup = () => child.kill();
  child.stderr.on('data', (d: Buffer) => {
    const text = String(d); errors = (errors + text).slice(-4000);
    emit({type: 'diagnostic', text: text.slice(-2000)});
    if (softDenied(text)) emit({type: 'activity', text: '승인이 필요한 동작을 건너뜀', detail: text.trim().slice(0, 500)});
  });
  createInterface({input: child.stdout}).on('line', line => { for (const event of geminiEvents(line, state)) emit(event); });
  child.on('error', e => finish('failed', e.message));
  child.on('close', code => {
    tools?.close();
    if ((config.conversationHistory || config.contextUpdate) && !stopped && state.result?.status === 'SUCCESS' && !config.prompt?.trim().startsWith('/')) emit({type: 'context_received'});
    const r = state.result;
    if (stopped || ['CANCELED', 'INTERRUPTED'].includes(r?.status ?? '')) return finish('stopped');
    if (r?.status === 'SUCCESS') return finish('completed');
    finish('failed', r?.error || errors.trim().split('\n').slice(-3).join('\n') || `Gemini 실행이 끝났어요 (코드 ${code}).`);
  });
}
