import {createHash} from 'node:crypto';
import {dynamicTool} from './app-tools.ts';
import {archiveImagesAtCompaction, claudeContent} from './attachments.ts';
import {toolContent} from './tool-content.ts';
import type {ClaudePart} from './tool-content.ts';
import {CompactionGate} from './context-budget.ts';
import {contextPrompt} from './context.ts';
import type {Inbound, RunHost} from './run-host.ts';
import type {ApiConfig, ApiProtocol, ApiUsage, BridgeEvent, Emit} from './types.ts';
import {text as t} from './language.ts';

export interface ApiBlock { type: string; [key: string]: any }
export interface ApiMessage { role: 'user' | 'assistant'; content: ApiBlock[] }
export interface ApiTool { name: string; description: string; inputSchema: unknown }
export interface ApiToolResult { content: ClaudePart[]; isError?: boolean }
export interface ApiLoop {
  api: ApiConfig;
  runId: string;
  system: string;
  messages: ApiMessage[];
  tools: ApiTool[];
  callTool(name: string, input: unknown): Promise<ApiToolResult>;
  signal: AbortSignal;
  emit: Emit;
  maxTurns?: number;
  takeInput?(): ApiBlock[][];
}
export interface ApiResult {
  status: 'completed' | 'failed' | 'stopped';
  error?: string;
  text: string;
  messages: ApiMessage[];
  usage: ApiUsage;
}
interface Reply { model?: string; content: ApiBlock[]; stop: 'end' | 'tools' | 'pause' | string; usage: ApiUsage }
interface Protocol {
  path: string;
  headers(key?: string): Record<string, string>;
  body(loop: ApiLoop, messages: ApiMessage[]): unknown;
  parse(reply: any, turn: number): Reply;
}

const MAX_TURNS = 100;
const MAX_TOKENS = 16000;
const cut = () => t('The reply was cut off at the length limit. Split the request and try again.', '답이 길이 제한에서 잘렸어요. 요청을 나눠서 다시 시도해 주세요.');
const full = () => t('The chat context is over the model limit. Continue in a new chat.', '대화 맥락이 모델 한도를 넘었어요. 새 대화에서 이어서 진행해 주세요.');
const refused = () => t('The model refused this request.', '모델이 이 요청을 거절했어요.');
const unreadable = () => t("Couldn't read the API reply. Check the address and protocol settings.", 'API 응답을 읽을 수 없어요. 주소와 프로토콜 설정을 확인해 주세요.');
const CANCELLED = 'The user canceled the run.';
const count = (value: unknown): number => typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
const textOf = (content: ApiBlock[]): string => content.filter(b => b.type === 'text').map(b => b.text).join('\n');

function openaiMessages(messages: ApiMessage[]): unknown[] {
  const part = (block: ApiBlock) => block.type === 'image'
    ? {type: 'image_url', image_url: {url: `data:${block.source.media_type};base64,${block.source.data}`}}
    : {type: 'text', text: block.text};
  return messages.flatMap(({role, content}): unknown[] => {
    if (role === 'assistant') {
      const calls = content.filter(b => b.type === 'tool_use').map(b => ({id: b.id, type: 'function', function: {name: b.name, arguments: JSON.stringify(b.input)}}));
      return [{role, content: textOf(content) || null, ...(calls.length ? {tool_calls: calls} : {})}];
    }
    const results = content.filter(b => b.type === 'tool_result');
    const rest = [...results.flatMap(b => b.content.filter((c: ApiBlock) => c.type === 'image')), ...content.filter(b => b.type !== 'tool_result')];
    return [
      ...results.map(b => ({role: 'tool', tool_call_id: b.tool_use_id, content: textOf(b.content)})),
      ...(rest.length ? [{role, content: rest.map(part)}] : []),
    ];
  });
}
const openai: Protocol = {
  path: '/chat/completions',
  headers: (key): Record<string, string> => key ? {authorization: `Bearer ${key}`} : {},
  body: ({api, system, tools}, messages) => ({
    model: api.model,
    ...(api.maxTokens ? {max_tokens: api.maxTokens} : {}),
    ...(api.effort ? {reasoning_effort: api.effort} : {}),
    ...(tools.length ? {tools: tools.map(t => ({type: 'function', function: {name: t.name, description: t.description, parameters: t.inputSchema}}))} : {}),
    messages: [...(system ? [{role: 'system', content: system}] : []), ...openaiMessages(messages)],
  }),
  parse: (reply, turn) => {
    const {message, finish_reason: reason} = reply.choices[0];
    const calls: ApiBlock[] = (message.tool_calls ?? []).map((item: any, index: number) => {
      const raw = item.function.arguments || '{}';
      const base = {type: 'tool_use', id: item.id || `call_${turn}_${index}`, name: item.function.name};
      try { return {...base, input: JSON.parse(raw)}; } catch { return {...base, input: {}, invalid: true}; }
    });
    const cacheReadTokens = count(reply.usage?.prompt_tokens_details?.cached_tokens);
    const cacheWriteTokens = count(reply.usage?.prompt_tokens_details?.cache_write_tokens);
    return {
      model: reply.model,
      content: [...(message.content ? [{type: 'text', text: message.content}] : []), ...calls],
      stop: reason === 'length' ? cut() : reason === 'content_filter' ? refused() : calls.length ? 'tools' : 'end',
      usage: {
        inputTokens: Math.max(count(reply.usage?.prompt_tokens) - cacheReadTokens - cacheWriteTokens, 0),
        outputTokens: count(reply.usage?.completion_tokens), cacheReadTokens, cacheWriteTokens,
      },
    };
  },
};
function stopOf(reason: unknown): string {
  switch (reason) {
    case 'tool_use': return 'tools';
    case 'pause_turn': return 'pause';
    case 'max_tokens': return cut();
    case 'refusal': return refused();
    case 'model_context_window_exceeded': return full();
    default: return 'end';
  }
}
const anthropic: Protocol = {
  path: '/v1/messages',
  headers: (key): Record<string, string> => ({'anthropic-version': '2026-10-21', ...(key ? {'x-api-key': key} : {})}),
  body: ({api, system, tools}, messages) => ({
    model: api.model,
    max_tokens: api.maxTokens ?? MAX_TOKENS,
    cache_control: {type: 'ephemeral'},
    ...(api.effort ? {output_config: {effort: api.effort}} : {}),
    ...(tools.length ? {tools: tools.map(t => ({name: t.name, description: t.description, input_schema: t.inputSchema}))} : {}),
    ...(system ? {system} : {}),
    messages,
  }),
  parse: reply => {
    if (!Array.isArray(reply.content)) throw new Error(unreadable());
    return {
      model: reply.model,
      content: reply.content,
      stop: stopOf(reply.stop_reason),
      usage: {
        inputTokens: count(reply.usage?.input_tokens), outputTokens: count(reply.usage?.output_tokens),
        cacheReadTokens: count(reply.usage?.cache_read_input_tokens), cacheWriteTokens: count(reply.usage?.cache_creation_input_tokens),
      },
    };
  },
};
const protocols: Record<ApiProtocol, Protocol> = {'openai-compatible': openai, 'anthropic-api': anthropic};

export function apiEndpoint(api: ApiConfig): string {
  const protocol = protocols[api.protocol];
  if (!protocol) throw new Error(t('This API protocol is not supported.', '지원하지 않는 API 프로토콜이에요.'));
  const url = new URL(api.baseUrl);
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) throw new Error(t('The API address must use https. http works only for a server on this Mac.', 'API 주소는 https여야 해요. http는 이 Mac 안의 서버에만 쓸 수 있어요.'));
  if (url.username || url.password) throw new Error(t("Don't put an account or key in the API address.", 'API 주소에 계정이나 키를 넣지 마세요.'));
  const base = url.pathname.replace(/\/+$/, '');
  return url.origin + (protocol.path.startsWith('/v1/') ? base.replace(/\/v1$/, '') : base) + protocol.path;
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : 1).map(([key, item]) => [key, canonical(item)]));
}
const sha = (text: string): string => createHash('sha256').update(text).digest('hex');
export function checkpoint(runId: string, turnIndex: number, step: number, messages: ApiMessage[]): BridgeEvent {
  const messagesHash = sha(JSON.stringify(canonical(messages)));
  return {type: 'checkpoint', turnIndex, checkpointId: sha(`${runId}:${turnIndex}:${step}:${messagesHash}`).slice(0, 32), messagesHash};
}

function withoutThinking(messages: ApiMessage[]): ApiMessage[] {
  return messages.map(message => {
    const content = message.content.filter(b => b.type !== 'thinking' && b.type !== 'redacted_thinking');
    if (content.length === message.content.length) return message;
    return {...message, content: content.length ? content : [{type: 'text', text: '[reasoning removed at compaction]'}]};
  });
}

async function ask(loop: ApiLoop, messages: ApiMessage[], turn: number): Promise<Reply> {
  const {api, signal} = loop;
  const protocol = protocols[api.protocol];
  const response = await fetch(apiEndpoint(api), {
    method: 'POST', signal, redirect: 'error',
    headers: {'content-type': 'application/json', ...protocol.headers(api.apiKey)},
    body: JSON.stringify(protocol.body(loop, messages)),
  });
  const raw = await response.text();
  let reply: any;
  try { reply = JSON.parse(raw); } catch { reply = null; }
  if (!response.ok) throw new Error(t('The API request failed ({status}). {detail}', 'API 요청이 실패했어요 ({status}). {detail}', {status: response.status, detail: String(reply?.error?.message ?? raw).slice(0, 500)}));
  try { return protocol.parse(reply, turn); } catch { throw new Error(unreadable()); }
}

async function runTool(loop: ApiLoop, block: ApiBlock): Promise<ApiBlock> {
  const result = (content: unknown[], isError?: boolean): ApiBlock => ({type: 'tool_result', tool_use_id: block.id, content, ...(isError ? {is_error: true} : {})});
  const failed = (text: string) => result([{type: 'text', text}], true);
  if (loop.signal.aborted) return failed(CANCELLED);
  if (block.invalid) return failed('The tool arguments were not valid JSON. Call the tool again with a JSON object.');
  if (!loop.tools.some(tool => tool.name === block.name)) return failed(`There is no tool named ${block.name}.`);
  let abort = () => {};
  const aborted = new Promise<ApiBlock>(resolve => { abort = () => resolve(failed(CANCELLED)); });
  loop.signal.addEventListener('abort', abort, {once: true});
  const called = async () => {
    try {
      const {content, isError} = await loop.callTool(block.name, block.input);
      return result(content.map(part => part.type === 'image' ? {type: 'image', source: {type: 'base64', media_type: part.mimeType, data: part.data}} : part), isError);
    } catch (error) {
      return failed(error instanceof Error ? error.message : String(error));
    }
  };
  try { return await Promise.race([called(), aborted]); } finally { loop.signal.removeEventListener('abort', abort); }
}

export async function runApiLoop(loop: ApiLoop): Promise<ApiResult> {
  const {api, emit, runId, signal} = loop;
  const gate = new CompactionGate();
  const usage: ApiUsage = {inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0};
  let messages = loop.messages, text = '';
  const end = (status: ApiResult['status'], error?: string): ApiResult => ({status, ...(error ? {error} : {}), text, messages, usage});
  try {
    for (let turn = 0; turn < (loop.maxTurns ?? MAX_TURNS); turn++) {
      const reply = await ask(loop, messages, turn);
      for (const key of Object.keys(usage) as Array<keyof ApiUsage>) usage[key] += reply.usage[key];
      const usedTokens = reply.usage.inputTokens + reply.usage.cacheReadTokens + reply.usage.cacheWriteTokens;
      if (turn === 0) emit({type: 'configuration', model: reply.model ?? api.model, effort: api.effort ?? 'default'});
      const said = textOf(reply.content);
      if (said) { text = said; emit({type: 'message', id: `api-${turn}`, text}); }
      emit({type: 'usage', data: {
        ...usage, input_tokens: reply.usage.inputTokens, cache_read_input_tokens: reply.usage.cacheReadTokens,
        context: {usedTokens, windowTokens: null, model: reply.model ?? api.model, source: 'last-request'},
      }});
      if (!['end', 'tools', 'pause'].includes(reply.stop)) return end('failed', reply.stop);
      messages = [...messages, {role: 'assistant', content: reply.content}];
      emit(checkpoint(runId, turn, 0, messages));
      if (reply.stop === 'end') {
        const added = (loop.takeInput?.() ?? []).flat();
        if (!added.length) return end('completed');
        messages = [...messages, {role: 'user', content: added}];
        continue;
      }
      if (reply.stop === 'pause') continue;
      const results: ApiBlock[] = [];
      const before = messages;
      for (const block of reply.content.filter(b => b.type === 'tool_use')) {
        emit({type: 'activity', text: block.name, detail: JSON.stringify(block.input).slice(0, 10000)});
        results.push(await runTool(loop, block));
        messages = [...before, {role: 'user', content: [...results]}];
        emit(checkpoint(runId, turn, results.length, messages));
      }
      if (signal.aborted) return end('stopped');
      const added = (loop.takeInput?.() ?? []).flat();
      if (added.length) messages = [...before, {role: 'user', content: [...results, ...added]}];
      if (gate.crossed(usedTokens)) {
        const archived = archiveImagesAtCompaction(messages, messages.length - 2);
        if (archived !== messages) messages = withoutThinking(archived);
      }
    }
    return end('failed', t('Stopped because tool calls went on too long. Split the remaining work and ask again.', '도구 호출이 너무 오래 이어져서 멈췄어요. 남은 일을 나눠서 다시 요청해 주세요.'));
  } catch (error) {
    if (signal.aborted) return end('stopped');
    const reason = error instanceof Error ? error.message : String(error);
    return end('failed', api.apiKey ? reason.replaceAll(api.apiKey, '***') : reason);
  }
}

export async function runApi(host: RunHost): Promise<void> {
  const {config, emit, finish, appTool, fullContext, runAbort} = host;
  const {api} = config;
  if (!api) throw new Error(t('The API provider is not set up.', 'API 프로바이더 설정이 없어요.'));
  if ((config.prompt ?? '').trim().startsWith('/')) throw new Error(t("The API provider doesn't support /commands here.", 'API 프로바이더는 여기서 /명령을 지원하지 않아요.'));
  emit({type: 'context_policy', revision: config.contextRevision, injectedChars: (config.contextUpdate || '').length});
  const {name, description, inputSchema} = dynamicTool();
  const waiting: Inbound[] = [];
  host.acceptInput = message => { waiting.push(message); };
  const takeInput = () => waiting.splice(0).map(message => {
    const content = claudeContent(message.prompt, message.attachments);
    host.steerAck(message.id, 'received');
    return typeof content === 'string' ? [{type: 'text', text: content}] : content as ApiBlock[];
  });
  const result = await runApiLoop({
    takeInput,
    api: {...api, effort: api.effort ?? config.effort ?? undefined},
    runId: config.runId ?? config.sessionId ?? '',
    system: fullContext(),
    messages: [{role: 'user', content: claudeContent(contextPrompt(config), config.attachments)}],
    tools: config.appTools && !config.readOnly ? [{name, description, inputSchema}] : [],
    callTool: async (_name, input) => {
      const {action, input: args} = (input ?? {}) as {action?: unknown; input?: unknown};
      const answer = await appTool({action: String(action ?? ''), input: typeof args === 'string' ? args : JSON.stringify(args ?? {})});
      return {content: toolContent(answer), isError: !!answer?.error};
    },
    signal: runAbort.signal,
    emit,
  });
  if ((config.conversationHistory || config.contextUpdate) && result.status === 'completed' && !config.prompt?.trim().startsWith('/')) emit({type: 'context_received'});
  for (const message of waiting.splice(0)) host.steerAck(message.id, 'defer');
  finish(result.status, result.error);
}
