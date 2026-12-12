import {answerInquiry} from './session-inquiry.ts';
import {uiCatalog} from './agent-ui.ts';
import {adaptiveWorkInstructions,recoveryAdvice} from './adaptive-work.ts';
import {taskOutcome,outcomeInstructions} from './task-outcome.ts';
import {BrowserSession} from './browser-session.ts';
import type {AskReply, BridgeEvent, Finish, RunConfig, TaskOutcome} from './types.ts';
const claudeQuery = query as unknown as Parameters<typeof answerInquiry>[2];
const errorText = (error: unknown): string => error instanceof Error ? error.message : String(error);

import {waitForRecheck,continuationInstructions,newWaitBudget} from './task-wait.ts';
import {chromeBrief, chromeInstructions as baseChromeInstructions} from './chrome-routing.ts';
import {BrowserLearningBatch,browserLearningInstructions} from './browser-learning.ts';
const chromeInstructions = baseChromeInstructions + '\n' + browserLearningInstructions;

import {approveCaptchaResult} from './captcha-tools.ts';
import {answerToolQuestion} from './tool-question.ts';
import {classifyAppTool} from './risk.ts';
import {isUsageLimit} from './limit-detect.ts';
import {grant} from './risk.ts';
import {runners,isProvider} from './runners.ts';
import type {Provider} from './runners.ts';
import type {Inbound, RunHost, ToolResult} from './run-host.ts';
import {runClaude} from './run-claude.ts';
import {runCodex} from './run-codex.ts';
import {runGemini} from './run-gemini.ts';
import {answerLight} from './light.ts';
import {botChatActions} from './app-tools.ts';
import {externalSessions} from './external-sessions.ts';
import {computerInstructions, needsAppToolApproval, browserEnvironmentError, isAction, toolHelp, sharedTodoAction, offer, onlyOffered} from './app-tools.ts';
import { query } from "@anthropic-ai/claude-agent-sdk";
import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";
const emit = (event: BridgeEvent) => { process.stdout.write(JSON.stringify(event) + "\n"); };
const pending = new Map<string, (reply: AskReply) => void>();
const appRequests = new Map<string, {resolve: (result: ToolResult) => void; timer: NodeJS.Timeout}>();
const runAbort = new AbortController();
const waitBudget = newWaitBudget();
let outcome: TaskOutcome | null=null;
const browserLearning = new BrowserLearningBatch();
const browserSession = new BrowserSession();
async function appTool(args: {action: string; input: string}): Promise<ToolResult>{
 if(!config.appTools || !isAction(args.action)) return {error:'T2E 도구를 사용할 수 없습니다.'};
 let parsed: any;try{parsed=JSON.parse(args.input)}catch{return {error:'input은 JSON 문자열이어야 합니다.'}};
 if(args.action==='task_result'||args.action==='help'&&parsed.action==='task_result'&&parsed.status){
  try{outcome=taskOutcome(parsed);return {recorded:true,outcome}}catch(e){return {error:errorText(e)}}
 }
 if(args.action==="wait" || args.action==="help" && parsed.action==="wait" && parsed.seconds!==undefined)
  return waitForRecheck(parsed,runAbort.signal,emit,waitBudget);
 if(args.action==="help" && parsed.action==="dev_servers" && parsed.operation){parsed={...parsed,action:parsed.operation};delete parsed.operation;args={...args,action:"dev_servers"};}
 if(args.action==="ui_catalog")return uiCatalog(parsed);
 if(args.action==="help"&&parsed.action==="session_inquiry"&&parsed.operation){args={...args,action:"session_inquiry"};}
 if(args.action==="help"&&parsed.action==="wait_for"&&parsed.kind){delete parsed.action;args={...args,action:"wait_for"};}
 if(args.action==="help")return toolHelp(parsed.action);
 args={...args,action:sharedTodoAction(args.action,parsed)};
 if(args.action==="agent_browser")args={...args,action:"playwright_browser"};
 if(args.action==='playwright_browser' && parsed.action==='learning_flush')return {error:'학습 정리는 실행이 끝나면 티투이가 자동으로 처리해요.'};
 const environmentError=browserEnvironmentError(args.action,parsed);
 if(environmentError)return {error:environmentError};
 if(config.botChat && !botChatActions.has(args.action))return {error:'봇 대화에서는 이 도구를 쓰지 않아요. 폴더나 외부 작업이 필요하면 bot_run으로 범위 안 프로젝트에 맡기세요.'};
 if(config.readOnly && needsAppToolApproval(args.action,parsed))return {error:'읽기 전용 대화에서는 변경 작업을 실행할 수 없습니다.'};
 if(config.permissionMode==='guarded'){
  const risk=classifyAppTool(args.action,parsed,{cwd:config.cwd,scriptsPath:config.scriptsPath,allowed:config.allowActions});
  const allowedOutward=risk.risk==='low'&&Boolean(risk.ask);
  if(risk.risk==='high'){const approval=await ask('permission','T2E '+args.action,JSON.stringify({reason:risk.reason,input:parsed}));if(!approval.allow)return {error:'사용자가 실행을 취소했습니다.'};grant(risk.ask);}
  else if(!allowedOutward && needsAppToolApproval(args.action,parsed)){const approval=await ask('permission','T2E '+args.action,JSON.stringify(parsed));if(!approval.allow)return {error:'사용자가 실행을 취소했습니다.'};}
 } else if(needsAppToolApproval(args.action,parsed) && config.permissionMode!=="bypass") {const approval=await ask('permission','T2E '+args.action,JSON.stringify(parsed));if(!approval.allow)return {error:'사용자가 실행을 취소했습니다.'};}
 let result=withBrowserRules(args.action,recoveryAdvice(args.action,parsed,await appRequest(args.action,browserLearning.observe(args.action,parsed))));
 ({result,input:parsed}=await answerToolQuestion(result,parsed,ask,next=>appRequest(args.action,next)) as {result: ToolResult; input: any});
 const required=approvalRequired(result);
 if(required){
  const approval=await ask('permission',required.title,required.details,undefined,undefined,undefined,required.operation);
  if(!approval.allow)return {error:'사용자가 실행을 취소했습니다.'};
  result=await appRequest(args.action,{...parsed,confirmToken:required.token});
 }
 return approveCaptchaResult(result,ask);
}
function approvalRequired(result: ToolResult): {title: string; details: string; token: string; operation?: string} | null{
 const value=(result as {approvalRequired?: unknown} | null)?.approvalRequired as Record<string, unknown> | undefined;
 if(!value||typeof value.title!=='string'||typeof value.token!=='string')return null;
 return {title:value.title,details:typeof value.details==='string'?value.details:'',token:value.token,operation:typeof value.operation==='string'?value.operation:undefined};
}
async function appRequest(action: string,parsed: unknown,timeoutMs=120000): Promise<ToolResult>{
 const id=randomUUID();return await new Promise<ToolResult>(resolve=>{const timer=setTimeout(()=>{appRequests.delete(id);resolve({error:'도구 응답 시간 초과. 변경 요청을 자동 재시도하지 마세요.'})},timeoutMs);appRequests.set(id,{resolve,timer});emit({type:'app_tool',id,action,args:parsed,requestedAt:Date.now()});});
}
let browserRulesSent=false;
function withBrowserRules(action: string,result: ToolResult): ToolResult{
 if(browserRulesSent||!['playwright_browser','browser_control','agent_browser','browser'].includes(action)||!result||typeof result!=='object')return result;
 browserRulesSent=true;
 return {...result,browserRules:chromeInstructions};
}
let steer: ((message: Inbound) => Promise<void> | void) | undefined;
const steerAck=(id: string | undefined,status: string)=>emit({type:"steer_ack",id,status});
let config!: RunConfig,
  stopped = false,
  stopAgent = () => {},
  cleanup = () => {},
  finished = false;
const input = createInterface({ input: process.stdin });
const finish: Finish = async (status, error) => {
  if (finished) return;
  finished = true;
  runAbort.abort();
  await browserLearning.finish(status, appRequest);
  await browserSession.finish(status,outcome,appRequest);
  const exit = () => process.exit(status === "failed" ? 1 : 0);
  process.stdout.write(JSON.stringify({ type: "done", status, error, ...(status==="failed"&&isUsageLimit(error)?{code:"usage_limit"}:{}), outcome: status==="completed"?outcome:null }) + "\n", exit);
  setTimeout(exit, 120000).unref();
  try {
    cleanup();
  } catch {}
  input.close();
}
function ask(kind: 'permission' | 'question' | 'captcha', title: string, details?: string, questions?: unknown[], id: string = randomUUID(), signal: AbortSignal = runAbort.signal, operation?: string): Promise<AskReply> {
  if(signal.aborted)return Promise.resolve({allow:false});
  return new Promise<AskReply>(resolve=>{
    const abort=()=>{pending.delete(id);emit({type:'resolved',id});settle({allow:false});};
    const settle=(value: AskReply)=>{signal.removeEventListener('abort',abort);resolve(value);};
    pending.set(id,settle);
    signal.addEventListener('abort',abort,{once:true});
    emit({ type: "approval", id, kind, title:kind==='question'?'확인이 필요해요':title, details:kind==='question'?undefined:details, questions, ...(operation?{operation}:{}) });
  });
}
input.on("line", async (line) => {
  try {
    const message: Inbound = JSON.parse(line);
    if (!config && ["start", "catalog", "capabilities", "limits", "external_sessions", "session_inquiry", "light"].includes(message.type)) {
      config = message as RunConfig;
      offer(config.actions, config.tools);
      if(message.type==="light"){try{emit({type:"light",data:await answerLight(config as Parameters<typeof answerLight>[0],cleanEnv(),claudeQuery)})}catch(error){emit({type:"light",data:{error:errorText(error),code:(error as {code?: string}).code||null}})}finish("completed");return;}
      if(message.type==="session_inquiry"){emit({type:"session_inquiry",data:await answerInquiry(config,cleanEnv(),claudeQuery)});finish("completed");return;}
      if(message.type==="external_sessions"){emit({type:"external_sessions",data:await externalSessions(config)});finish("completed");return;}
      config.catalog = message.type === "catalog";
      config.capabilities = message.type === "capabilities";
      config.limits = message.type === "limits";
      await run[config.provider as Provider](host);
    } else if (message.type === "steer") {
      if(!steer||finished||stopped)steerAck(message.id,"defer");
      else try{outcome=null;await steer(message)}catch{steerAck(message.id,"uncertain")}
    } else if (message.type === "tool_result") {
      const id=message.id ?? '';
      const r=appRequests.get(id);if(r){clearTimeout(r.timer);appRequests.delete(id);r.resolve(message.error?{error:message.error}:message.result);}
    } else if (message.type === "answer") {
      const id = message.id ?? '';
      const resolve = pending.get(id);
      if (resolve) {
        pending.delete(id);
        emit({ type: "resolved", id });
        resolve({allow: !!message.allow, answers: message.answers});
      }
    } else if (message.type === "stop") {
      stopped = true;
      runAbort.abort();
      for (const resolve of pending.values()) resolve({ allow: false });
      pending.clear();
      stopAgent();
      setTimeout(() => finish("stopped"), 1500);
    }
  } catch (error) {
    finish(stopped ? "stopped" : "failed", errorText(error));
  }
});
input.on("close", () => {
  if (!finished) {
    stopped = true;
    runAbort.abort();
    stopAgent();
    setTimeout(() => process.exit(0), 100);
  }
});
process.on("SIGTERM", () => {
  stopped = true;
  runAbort.abort();
  stopAgent();
  setTimeout(() => process.exit(0), 200);
});

const host: RunHost = {
  get config() { return config; },
  get stopped() { return stopped; },
  get finished() { return finished; },
  get stopAgent() { return stopAgent; },
  set stopAgent(fn) { stopAgent = fn; },
  get cleanup() { return cleanup; },
  set cleanup(fn) { cleanup = fn; },
  get steer() { return steer; },
  set steer(fn) { steer = fn; },
  emit, finish, appTool, ask, steerAck, fullContext, cleanEnv, runAbort,
};
const run: {readonly [P in Provider]: (host: RunHost) => Promise<void>} = {
  claude: runClaude,
  codex: runCodex,
  gemini: runGemini,
};
function fullContext() {
  if (!config.appTools || config.readOnly) return config.context ?? "";
  const machine = isAction("desktop") || isAction("playwright_browser") ? [computerInstructions] : [];
  const chrome = isAction("playwright_browser") ? [chromeBrief] : [];
  const rules = config.botChat
    ? [adaptiveWorkInstructions, outcomeInstructions]
    : [...machine, ...chrome, continuationInstructions, adaptiveWorkInstructions, outcomeInstructions];
  return (config.context ?? "") + "\n" + rules.map(onlyOffered).filter(Boolean).join("\n");
}
function profileEnv(env: NodeJS.ProcessEnv, cfg?: RunConfig) {
  const dirs = cfg?.runnerProfileDirs;
  const claudeDir = dirs?.claude ?? (cfg?.provider === "claude" ? cfg.runnerProfileDir : undefined);
  if (claudeDir) env.CLAUDE_CONFIG_DIR = claudeDir;
  const codexDir = dirs?.codex ?? (cfg?.provider === "codex" ? cfg.runnerProfileDir : undefined);
  if (codexDir) env.CODEX_HOME = codexDir;
  const geminiDir = dirs?.gemini ?? (cfg?.provider === "gemini" ? cfg.runnerProfileDir : undefined);
  if (cfg?.provider === "gemini" && geminiDir) {
    const realHome = process.env.HOME;
    if (realHome) {
      if (!env.CARGO_HOME) env.CARGO_HOME = `${realHome}/.cargo`;
      if (!env.RUSTUP_HOME) env.RUSTUP_HOME = `${realHome}/.rustup`;
      if (!env.GOPATH) env.GOPATH = `${realHome}/go`;
      if (!env.PNPM_HOME) env.PNPM_HOME = `${realHome}/Library/pnpm`;
      if (!env.NPM_CONFIG_CACHE) env.NPM_CONFIG_CACHE = `${realHome}/.npm`;
    }
    env.HOME = geminiDir;
    env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE = "1";
  }
}
function cleanEnv() {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    ...(isProvider(config?.provider) ? runners[config.provider].compaction.env(process.env) : {}),
  };
  for (const key of [
    "ANTHROPIC_API_KEY",
    "ANTHROPIC_AUTH_TOKEN",
    "ANTHROPIC_BASE_URL",
    "OPENAI_API_KEY",
    "OPENAI_BASE_URL",
    "CODEX_API_KEY",
    "GEMINI_API_KEY",
    "GOOGLE_API_KEY",
    "GOOGLE_GENAI_USE_VERTEXAI",
    "CLAUDE_CODE_OAUTH_TOKEN",
    "CLAUDECODE",
    "CLAUDE_CODE_USE_BEDROCK",
    "CLAUDE_CODE_USE_VERTEX",
    "CLAUDE_CODE_USE_FOUNDRY",
  ])
    delete env[key];
  profileEnv(env, config);
  return env;
}
