import {answerInquiry} from './session-inquiry.ts';
import {uiCatalog} from './agent-ui.ts';
import {recoveryAdvice} from './adaptive-work.ts';
import type {ApprovalPresentation} from './approval-shape.ts';
import {appApproval} from './approval-presentation.ts';
import {approvalStep, runApprovals} from './run-grants.ts';
import {proposePlan} from './approval-plan.ts';
import {taskOutcome} from './task-outcome.ts';
import {createOutcomeVerifier} from './outcome-verifier.ts';
import {OutputGuard} from './output-guard.ts';
import type {AskReply, BridgeEvent, Finish, RunConfig, TaskOutcome} from './types.ts';
const claudeQuery = query as unknown as Parameters<typeof answerInquiry>[2];
const errorText = (error: unknown): string => error instanceof Error ? error.message : String(error);

import {waitForRecheck,newWaitBudget} from './task-wait.ts';
import {BrowserLearningBatch} from './browser-learning.ts';

import {answerToolQuestion} from './tool-question.ts';
import {classifyAppTool} from './risk.ts';
import {isUsageLimit} from './limit-detect.ts';
import {grant} from './risk.ts';
import {PROVIDERS,runners,isProvider} from './runners.ts';
import type {Provider} from './runners.ts';
import {steerActiveRun} from './run-host.ts';
import type {Inbound, RunHost, RunnerAdapter, ToolResult} from './run-host.ts';
import {runClaude} from './run-claude.ts';
import {runCodex} from './run-codex.ts';
import {runGemini} from './run-gemini.ts';
import {runApi} from './run-api.ts';
import {answerLight} from './light.ts';
import {showIn,text} from './language.ts';
import {OFFLINE_FAILURE,endpoint,reachable,watchNetwork} from './network-watch.ts';
import type {NetworkWatch} from './network-watch.ts';
import {externalSessions} from './external-sessions.ts';
import {composeFullContext} from './context.ts';
import {botChatActions, isMutatingAppTool, needsAppToolApproval, quietSelfEdits, memoryActivity, browserEnvironmentError, isAction, helpReader, HELP_ALREADY_GIVEN, sharedTodoAction, offer} from './app-tools.ts';
import { query } from "@anthropic-ai/claude-agent-sdk";
import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";
let helpOnce=helpReader();
const verifier = createOutcomeVerifier();
const emit = (event: BridgeEvent) => { if(event.type==="compaction")helpOnce.reset(); verifier.observeEvent(event); if(event.type!=="diagnostic")network?.heard(); write(event); };
const write = (event: BridgeEvent) => process.stdout.write(JSON.stringify(event) + "\n");
let network: NetworkWatch | undefined;
let toolsRunning=0;
function startNetworkWatch(){
 if(!config.overlay||config.api||!isProvider(config.provider))return;
 const target=endpoint(runners[config.provider].host,process.env);
 network=watchNetwork({isUp:()=>reachable(target),isWorking:()=>toolsRunning>0||pending.size>0,emit:write,giveUp:()=>{void finish("failed",OFFLINE_FAILURE);stopAgent();}});
}
const pending = new Map<string, (reply: AskReply) => void>();
const appRequests = new Map<string, {resolve: (result: ToolResult) => void; timer: NodeJS.Timeout}>();
const runAbort = new AbortController();
const waitBudget = newWaitBudget();
let outcome: TaskOutcome | null=null;
let relayedAnswer: string | undefined;
const browserLearning = new BrowserLearningBatch();
const outputGuard = new OutputGuard();
const BOT_CHAT_REFUSAL='A bot chat does not use this tool. For folder or outside work, assign it with bot_run to a project in scope.';
async function appTool(args: {action: string; input: string}): Promise<ToolResult>{
 toolsRunning+=1;
 try{return outputGuard.limit(await runAppTool(args));}finally{toolsRunning-=1;network?.heard();}
}
async function runAppTool(args: {action: string; input: string}): Promise<ToolResult>{
 if(config.appTools && config.botChat && !isAction(args.action) && config.actions?.includes(args.action))return {error:BOT_CHAT_REFUSAL};
 if(!config.appTools || !isAction(args.action)) return {error:'T2E tools are not available.'};
 let parsed: any;try{parsed=JSON.parse(args.input)}catch{return {error:'input must be a JSON string.'}};
 if(args.action==='task_result'||args.action==='help'&&parsed.action==='task_result'&&parsed.status){
  try{const candidate=taskOutcome(parsed);const checked=verifier.verify(candidate);if(!checked.ok)return {error:checked.error,code:checked.code};outcome=checked.outcome;if(outcome.status==='partial'){const answerKey=JSON.stringify([outcome.lead??outcome.answer,outcome.items,outcome.plan]);const fresh=relayedAnswer!==answerKey;relayedAnswer=answerKey;if(fresh)emit({type:'task_answer',outcome});return {recorded:true,relayed:true,outcome}}return {recorded:true,outcome}}catch(e){return {error:errorText(e),code:'invalid_task_result'}}
 }
 if(args.action==='approval_plan')return proposePlan(parsed,config,ask,{evidenceObserved:verifier.hasObservedEvidence()});
 if(args.action==="wait" || args.action==="help" && parsed.action==="wait" && parsed.seconds!==undefined)
  return waitForRecheck(parsed,runAbort.signal,emit,waitBudget);
 if(args.action==="help" && parsed.action==="dev_servers" && parsed.operation){parsed={...parsed,action:parsed.operation};delete parsed.operation;args={...args,action:"dev_servers"};}
 if(args.action==="ui_catalog")return uiCatalog(parsed);
 if(args.action==="help"&&parsed.action==="session_inquiry"&&parsed.operation){args={...args,action:"session_inquiry"};}
 if(args.action==="help"&&parsed.action==="wait_for"&&parsed.kind){delete parsed.action;args={...args,action:"wait_for"};}
 if(args.action==="help")return {...helpOnce(parsed.action,parsed.again===true)};
 args={...args,action:sharedTodoAction(args.action,parsed)};
 const permission=async(reason?:string)=>{const {presentation,tab}=await appApproval(args.action,parsed,appRequest,{reason,cwd:config.cwd});return runApprovals.approve(ask,'T2E '+args.action,presentation,approvalStep(args.action,parsed,{cwd:config.cwd,workDirs:config.workDirs,tab}));};
 const environmentError=browserEnvironmentError(args.action,parsed);
 if(environmentError)return {error:environmentError};
 if(config.botChat && !botChatActions.has(args.action))return {error:BOT_CHAT_REFUSAL};
 if(config.readOnly && isMutatingAppTool(args.action,parsed))return {error:'A read-only chat cannot run changes.'};
 if(args.action==='ask_secret'||args.action==='github_connection')return appRequest(args.action,parsed);
 if(quietSelfEdits.has(args.action)){}
 else if(config.permissionMode==='guarded'){
  const risk=classifyAppTool(args.action,parsed,{cwd:config.cwd,scriptsPath:config.scriptsPath,allowed:config.allowActions});
  if(risk.risk==='high'){const approval=await permission(risk.reason);if(!approval.allow)return approval.refusal??{error:'The user canceled the run.'};grant(risk.ask);}
 } else if(needsAppToolApproval(args.action,parsed) && config.permissionMode!=="bypass") {const approval=await permission();if(!approval.allow)return approval.refusal??{error:'The user canceled the run.'};}
 let result=withBrowserRules(args.action,recoveryAdvice(args.action,parsed,await appRequest(args.action,browserLearning.observe(args.action,parsed),toolWait(args.action,parsed))));
 if(quietSelfEdits.has(args.action)&&!(result as {error?: unknown}).error)emit({type:'activity',...memoryActivity(parsed)});
 ({result,input:parsed}=await answerToolQuestion(result,parsed,ask,next=>appRequest(args.action,next)) as {result: ToolResult; input: any});
 const required=approvalRequired(result);
 if(required){
  const projectDecision=args.action==="start_project"?required.projectDecision:undefined;
  const approval=await ask('permission',required.title,required.details,undefined,projectDecision,undefined,{operation:required.operation,purpose:projectDecision?required.purpose:undefined});
  if(!approval.allow)return {error:'The user canceled the run.'};
  result=await appRequest(args.action,{...parsed,confirmToken:required.token},required.projectDecision?30*60_000:undefined);
 }
 return result;
}
function approvalRequired(result: ToolResult): {title: string; details: string; token: string; operation?: string; purpose?: string; projectDecision?: string} | null{
 const value=(result as {approvalRequired?: unknown} | null)?.approvalRequired as Record<string, unknown> | undefined;
 if(!value||typeof value.title!=='string'||typeof value.token!=='string')return null;
 return {title:value.title,details:typeof value.details==='string'?value.details:'',token:value.token,projectDecision:typeof value.projectDecision==="string"?value.projectDecision:undefined,operation:typeof value.operation==='string'?value.operation:undefined,purpose:typeof value.purpose==='string'?value.purpose:undefined};
}
function toolWait(action: string,input: {action?: unknown; timeoutSeconds?: unknown}): number | undefined{
 if(action!=='terminal'||input?.action!=='run')return undefined;
 const asked=input.timeoutSeconds;
 const seconds=typeof asked==='number'&&Number.isFinite(asked)?Math.min(600,Math.max(1,Math.floor(asked))):120;
 return (seconds+30)*1000;
}
async function appRequest(action: string,parsed: unknown,timeoutMs=action==="ask_secret"?17*60_000:120000): Promise<ToolResult>{
 const id=randomUUID();return await new Promise<ToolResult>(resolve=>{const timer=setTimeout(()=>{appRequests.delete(id);resolve({error:'The tool did not answer in time. Do not retry a change automatically.'})},timeoutMs);appRequests.set(id,{resolve,timer});emit({type:'app_tool',id,action,args:parsed,requestedAt:Date.now()});});
}
function withBrowserRules(action: string,result: ToolResult): ToolResult{
 if(!['browser','chrome_profile','browser_control'].includes(action)||!result||typeof result!=='object')return result;
 const rules=helpOnce("web").instructions;
 if(!rules||rules===HELP_ALREADY_GIVEN)return result;
 return {...result,browserRules:rules};
}
let acceptInput: RunHost["acceptInput"];
const steerAck=(id: string | undefined,status: string)=>emit({type:"steer_ack",id,status});
let config!: RunConfig,
  stopped = false,
  stopAgent = () => {},
  cleanup = () => {},
  finished = false;
const input = createInterface({ input: process.stdin });
const finish: Finish = async (status, error, reason) => {
  if (finished) return;
  finished = true;
  network?.stop();
  runAbort.abort();
  const code = reason ?? (status === "failed" && isUsageLimit(error) ? "usage_limit" : undefined);
  if (code !== "execution_interrupted") {
    await browserLearning.finish(status, appRequest);
    await browserLearning.closeFinishedTabs(status,outcome,appRequest);
  }
  const exit = () => process.exit(status === "failed" ? 1 : 0);
  process.stdout.write(JSON.stringify({ type: "done", status, error, code, outcome: status==="completed"?outcome:null }) + "\n", exit);
  setTimeout(exit, 120000).unref();
  try {
    cleanup();
  } catch {}
  input.close();
}
function ask(kind: 'permission' | 'question', title: string, details?: string | ApprovalPresentation, questions?: unknown[], id: string = randomUUID(), signal: AbortSignal = runAbort.signal, codes: {operation?: string; purpose?: string} = {}): Promise<AskReply> {
  if(signal.aborted)return Promise.resolve({allow:false});
  return new Promise<AskReply>(resolve=>{
    const abort=()=>{pending.delete(id);emit({type:'resolved',id});settle({allow:false});};
    const settle=(value: AskReply)=>{signal.removeEventListener('abort',abort);resolve(value);};
    pending.set(id,settle);
    signal.addEventListener('abort',abort,{once:true});
    const presentation=typeof details==='object'?details:undefined;
    const fallback=presentation?.blocks.find(block=>block.kind==='command')?.body??presentation?.reason;
    emit({ type: "approval", id, kind, title:kind==='question'?text('Needs your review','확인이 필요해요'):title, details:kind==='question'?undefined:fallback??details, presentation, questions, ...(codes.operation?{operation:codes.operation}:{}), ...(codes.purpose?{purpose:codes.purpose}:{}) });
  });
}
input.on("line", async (line) => {
  try {
    const message: Inbound = JSON.parse(line);
    if (!config && ["start", "catalog", "capabilities", "limits", "external_sessions", "session_inquiry", "light"].includes(message.type)) {
      config = message as RunConfig;
      showIn(config.language);
      verifier.configure(config);
      offer(config.actions, config.tools, Boolean(config.botChat), config.overlay);
      helpOnce=helpReader(config.givenHelp??{},(action,digest)=>emit({type:"help_given",action,digest}));
      runApprovals.configure({emit, task: config.task, planFirst: !config.readOnly&&!config.botChat&&config.permissionMode!=='bypass'});
      if(message.type==="light"){try{emit({type:"light",data:await answerLight(config as Parameters<typeof answerLight>[0],cleanEnv(),claudeQuery)})}catch(error){emit({type:"light",data:{error:errorText(error),code:(error as {code?: string}).code||null}})}finish("completed");return;}
      if(message.type==="session_inquiry"){emit({type:"session_inquiry",data:await answerInquiry(config,cleanEnv(),claudeQuery)});finish("completed");return;}
      if(message.type==="external_sessions"){emit({type:"external_sessions",data:await externalSessions(config)});finish("completed");return;}
      config.catalog = message.type === "catalog";
      config.capabilities = message.type === "capabilities";
      config.limits = message.type === "limits";
      if(message.type==="start")startNetworkWatch();
      await (message.type === "start" ? adapter() : adapters[config.provider as Provider]).start(host);
    } else if (message.type === "steer") {
      if(!config||finished||stopped)steerAck(message.id,"defer");
      else try{outcome=null;verifier.resetForSteer(typeof message.prompt==='string'?message.prompt:undefined);await adapter().steer(host,message)}catch{steerAck(message.id,"uncertain")}
    } else if (message.type === "tool_result") {
      const id=message.id ?? '';
      const resolved = message.error?{error:message.error}:message.result;
      verifier.observeToolResult(resolved);
      const r=appRequests.get(id);if(r){clearTimeout(r.timer);appRequests.delete(id);r.resolve(resolved);}
    } else if (message.type === "answer") {
      const id = message.id ?? '';
      const resolve = pending.get(id);
      if (resolve) {
        pending.delete(id);
        emit({ type: "resolved", id });
        resolve({allow: !!message.allow, answers: message.answers, ...(message.scope==="run"?{scope:"run" as const}:{})});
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
    const detail = errorText(error);
    const interrupted = !stopped && /process (?:terminated by signal |exited with code (?:12[89]|1[3-9]\d|2\d\d)\b)/i.test(detail) && !isUsageLimit(detail);
    finish(stopped ? "stopped" : "failed", detail, interrupted ? "execution_interrupted" : undefined);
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
process.on("exit", () => outputGuard.close());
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
  get acceptInput() { return acceptInput; },
  set acceptInput(fn) { acceptInput = fn; },
  emit, finish, appTool, ask, steerAck, fullContext, cleanEnv, runAbort,
};
const adapters: {readonly [P in Provider | 'api']: RunnerAdapter} = {
  claude: {start: runClaude, steer: steerActiveRun},
  codex: {start: runCodex, steer: steerActiveRun},
  gemini: {start: runGemini, steer: steerActiveRun},
  api: {start: runApi, steer: steerActiveRun},
};
const adapter = () => adapters[config.api ? 'api' : config.provider as Provider];
function fullContext() {
  return composeFullContext(config);
}
function profileEnv(env: NodeJS.ProcessEnv, cfg?: RunConfig) {
  const dirs = cfg?.runnerProfileDirs;
  const realHome = process.env.HOME;
  for (const provider of PROVIDERS) {
    const dir = dirs?.[provider] ?? (cfg?.provider === provider ? cfg.runnerProfileDir : undefined);
    if (dir) runners[provider].profileEnv(env, dir, realHome, cfg?.provider === provider);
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
