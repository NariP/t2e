
import {questionHook} from './claude-questions.ts';
import {managedServerHook} from './dev-servers.ts';
import {existsSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {isSupersededClaudeResult} from "./claude-result.ts";
import {ClaudeBackgroundTasks,ClaudeSubagents,backgroundCompletionPrompt} from './claude-background.ts';
import {taggedBrowserHook} from './chrome-routing.ts';
import {claudeContext} from './context-meter.ts';
import {presentApproval} from './approval-presentation.ts';
import {classifyClaudeTool} from './risk.ts';
import {grant} from './risk.ts';
import {approvalStep, runApprovals} from './run-grants.ts';
import {contextPrompt,skillNote} from "./context.ts";
import {claudeLimits} from './limits.ts';
import {claudeTools} from './app-tools.ts';
import {claudeContent} from "./attachments.ts";
import { query } from "@anthropic-ai/claude-agent-sdk";
import type { EffortLevel, HookCallback, McpServerConfig, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { randomUUID } from "node:crypto";
import { readClaudeAuth } from './claude-auth-cache.ts';
import type {EngineMessage, RunHost} from './run-host.ts';
import type {RunConfig} from './types.ts';
import {text as t} from './language.ts';
interface ClaudeInput {
  type: 'user';
  uuid: string;
  priority?: 'now';
  message: {role: 'user'; content: string | ReturnType<typeof claudeContent>};
  parent_tool_use_id: null;
}
const sdkHook = (fn: (event: any, id?: unknown, options?: {signal?: AbortSignal}) => Promise<unknown>): HookCallback =>
  (input, id, options) => fn(input, id, options) as ReturnType<HookCallback>;
const bundledHelper=fileURLToPath(new URL('./dev-servers.mjs',import.meta.url));
const devServerHelper=existsSync(bundledHelper)?bundledHelper:fileURLToPath(new URL('./dev-servers.ts',import.meta.url));
export const claudeBashHooks=(config: RunConfig)=>[managedServerHook(config,devServerHelper),taggedBrowserHook(config)];

const CODE_MODE='CLAUDE_CODE_EXPERIMENTAL_CODE_MODE';
const STOP_CHILDREN_MS=800;
const outputCaps={BASH_MAX_OUTPUT_LENGTH:'16000',CLAUDE_CODE_FILE_READ_MAX_OUTPUT_TOKENS:'15000'};
function configuredServers(file: string): Record<string, unknown> {
  try{return JSON.parse(readFileSync(file,'utf8')).mcpServers??{};}catch{return {};}
}
export function allowedServers(config: RunConfig,env: NodeJS.ProcessEnv): Record<string, McpServerConfig> {
  const names=(config.allowedMcps??[]).filter(name=>name!=='t2e');
  if(!names.length)return {};
  const known={...configuredServers(join(env.CLAUDE_CONFIG_DIR||env.HOME||'','.claude.json')),...configuredServers(join(config.cwd??'','.mcp.json'))};
  return Object.fromEntries(names.filter(name=>Object.hasOwn(known,name)).map(name=>[name,known[name] as McpServerConfig]));
}
export async function runClaude(host: RunHost) {
  const {emit,appTool,steerAck,finish,ask,fullContext,cleanEnv,runAbort}=host;
  const config=host.config;
  const env: NodeJS.ProcessEnv = {...outputCaps,...cleanEnv()};
  delete env[CODE_MODE];
  const auth = readClaudeAuth(config.claudePath, env);
  if (
    !auth.loggedIn ||
    auth.authMethod !== "claude.ai" ||
    auth.apiProvider !== "firstParty"
  )
    throw new Error(
      t("Sign in to Claude Code with a subscription account. T2E doesn't run with an API key.", "Claude Code에서 구독 계정으로 로그인해 주세요. API 키로는 실행하지 않습니다."),
    );
  const controller = new AbortController();
  host.stopAgent = () => controller.abort();
  host.cleanup = () => controller.abort();
  if (config.limits) {
    async function* idle(){await new Promise(()=>{});}
    const q=query({prompt:idle(),options:{cwd:config.cwd,pathToClaudeCodeExecutable:config.claudePath,env,abortController:controller,settingSources:[],permissionMode:"default",canUseTool:async()=>({behavior:"deny",message:"Only the usage lookup runs here."})}});
    try{const method=q.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET;if(typeof method!=="function")throw new Error(t("This Claude Code version can't look up subscription limits. Update it, then check again.","이 Claude Code 버전은 구독 한도 조회를 제공하지 않습니다. 업데이트 후 다시 확인하세요."));emit({type:"limits",data:claudeLimits(await method.call(q,{skipBehaviors:true}) as Parameters<typeof claudeLimits>[0])});}finally{q.close();}
    finish("completed");return;
  }
  if (config.capabilities) {
    async function* idle() { await new Promise(() => {}); }
    const session = query({ prompt: idle(), options: {
      cwd: config.cwd, pathToClaudeCodeExecutable: config.claudePath, env,
      abortController: controller, settingSources: ["user", "project", "local"], extraArgs:{"no-chrome":null},
      permissionMode: "default", canUseTool: async () => ({ behavior: "deny", message: "Tools do not run during a list lookup." }),
    }});
    try {
      const [commands, agents, servers] = await Promise.all([
        session.supportedCommands(), session.supportedAgents(), session.mcpServerStatus(),
      ]);
      emit({ type: "capabilities", data: {
        provider: "claude", fetchedAt: new Date().toISOString(),
        commands: commands.map(c => ({ name: c.name, description: c.description || "", insert: `/${c.name} `, kind: c.builtin ? "command" : "skill", enabled: true })),
        agents: agents.map(a => ({ name: a.name, description: a.description || "" })),
        servers: servers.map(server => ({ name: server.name, status: server.status, canAuthenticate: server.status === "needs-auth" || ["http", "sse", "claudeai-proxy"].includes(server.config?.type ?? ""), tools: (server.tools || []).map(t => ({ name: t.name, description: t.description || "" })) })),
        note: t("This list comes from the project settings. Running a tool still follows the existing permissions and approvals.", "프로젝트 설정에서 발견한 목록입니다. 도구 실행에는 기존 권한과 승인이 적용됩니다."),
      }});
    } finally { session.close(); }
    finish("completed"); return;
  }
  if (config.catalog) {
    async function* idle() {
      await new Promise(() => {});
    }
    const catalogQuery = query({
      prompt: idle(),
      options: {
        pathToClaudeCodeExecutable: config.claudePath,
        env,
        abortController: controller,
        settingSources: [],
        permissionMode: "default",
      },
    });
    try {
      const models = await catalogQuery.supportedModels();
      emit({
        type: "catalog",
        models: models.map((m) => ({
          id: m.value,
          name: m.displayName,
          efforts: m.supportedEffortLevels || [],
          description: m.description,
        })),
      });
    } finally {
      catalogQuery.close();
    }
    finish("completed");
    return;
  }
  if(config.enableCodeMode===true&&!config.readOnly&&!config.botChat)env[CODE_MODE]='1';
  emit({type:"context_policy",revision:config.contextRevision,injectedChars:(config.contextUpdate||"").length});
  const initialInputId=randomUUID();
  const prompt=config.prompt ?? "";
  const inputs: ClaudeInput[]=[{type:"user",uuid:initialInputId,message:{role:"user",content:claudeContent(contextPrompt(config),config.attachments)},parent_tool_use_id:null}];
  let wake: (() => void) | undefined,endingTimer: NodeJS.Timeout | undefined;
  let latestInputId: string=initialInputId;
  const awaiting=new Set<string>([initialInputId]);
  const submitted=new Set<string>([initialInputId]);
  const internalInputs=new Set<string>([initialInputId]);
  const background=new ClaudeBackgroundTasks();
  const subagents=new ClaudeSubagents(config.runId??config.sessionId??'',emit);
  async function* prompts(): AsyncGenerator<ClaudeInput>{
    while(!host.finished&&!host.stopped){
      const next=inputs.shift();
      if(next)yield next;
      else await new Promise<void>(resolve=>{wake=resolve});
    }
  }
  host.acceptInput=async packet=>{
    const uuid=(packet.id ?? '').replace(/^remote-/,"");
    const content=claudeContent(packet.prompt+skillNote(packet.skills),packet.attachments);
    awaiting.add(uuid);submitted.add(uuid);latestInputId=uuid;
    inputs.push({type:"user",uuid,priority:"now",message:{role:"user",content},parent_tool_use_id:null});
    wake?.();
  };
  host.cleanup=()=>{clearTimeout(endingTimer);wake?.();controller.abort()};
  const q = query({
    prompt: prompts() as unknown as AsyncIterable<SDKUserMessage>,
    options: {
      cwd: config.cwd,
      pathToClaudeCodeExecutable: config.claudePath,
      env,
      abortController: controller,
      extraArgs:{"no-chrome":null},
      permissionMode: !config.readOnly && config.permissionMode==="bypass" && !config.botChat && !config.overlay ? "bypassPermissions" : "default",
      ...(!config.readOnly && config.permissionMode==="bypass" && !config.botChat && !config.overlay ? {allowDangerouslySkipPermissions:true} : {}),
      ...(config.appTools&&!config.readOnly ? {mcpServers:{...(config.overlay ? {} : allowedServers(config,env)),...claudeTools(appTool)}} : {}),
      ...(config.overlay ? { tools: [], persistSession: true } : {}),
      ...(config.readOnly ? { tools: ["Read", "Glob", "Grep"] } : {}),
      ...(config.botChat ? { disallowedTools: ["Bash","BashOutput","KillShell","Edit","MultiEdit","Write","NotebookEdit"] } : {}),
      ...(config.botChat || config.botTask || config.strictMcp ? { strictMcpConfig: true } : {}),
      ...(config.model ? { model: config.model } : {}),
      ...(config.effort ? { effort: config.effort as EffortLevel } : {}),
      settingSources: config.botChat || config.overlay ? [] : config.botTask ? ["project", "local"] : ["user", "project", "local"],
      ...(config.workDirs?.length ? { additionalDirectories: config.workDirs } : {}),
      ...(config.resume ? { resume: config.resume } : {}),
      includePartialMessages: true,
      hooks: {PreToolUse:[{matcher:"Bash",hooks:claudeBashHooks(config).map(hook=>sdkHook(hook))},...(!config.readOnly&&config.permissionMode==='bypass'&&!config.botChat?[{matcher:'AskUserQuestion',timeout:86400,hooks:[sdkHook(questionHook(ask,runAbort.signal))]}]:[])]},
      systemPrompt: config.overlay ? fullContext() : {
        type: "preset",
        preset: "claude_code",
        append: fullContext(),
      },
      canUseTool: async (tool, args, options) => {
        if(config.readOnly) return ["Read","Glob","Grep"].includes(tool) ? {behavior:"allow",updatedInput:args} : {behavior:"deny",message:"This is a read-only review."};
        if(tool.startsWith("mcp__t2e__")) return {behavior:"allow",updatedInput:args};
        if(config.overlay) return {behavior:"deny",message:"Tii Overlay uses the desktop overlay tools."};
        if(config.botChat && !["Read","Glob","Grep","WebSearch","WebFetch","AskUserQuestion"].includes(tool)) return {behavior:"deny",message:"A bot chat does not change files or run commands. Assign the work to a project with bot_run."};
        let approvalReason: string | undefined;
        if(tool!=="AskUserQuestion" && (config.permissionMode==="guarded"||config.botChat)){
          const risk=classifyClaudeTool(tool,args,config.cwd,{outward:true,allowed:config.allowActions,workDirs:config.workDirs});
          if(risk.risk==="low") return {behavior:"allow",updatedInput:args};
          approvalReason=risk.reason;
          args={...args};Object.defineProperty(args,"__t2eAsk",{value:risk.ask,enumerable:false});
        }
        if (options.signal.aborted)
          return { behavior: "deny", message: "The task was stopped." };
        const answer = tool === "AskUserQuestion"
          ? await ask("question", tool, undefined, args.questions as unknown[])
          : await runApprovals.approve(ask, tool, presentApproval(tool,args,{reason:approvalReason,cwd:config.cwd}), approvalStep(tool,args,{cwd:config.cwd,workDirs:config.workDirs}));
        if (answer.allow) grant(args.__t2eAsk as string | undefined);
        if (answer.allow)
          return {
            behavior: "allow",
            updatedInput:
              tool === "AskUserQuestion"
                ? { ...args, answers: answer.answers || {} }
                : args,
          };
        return {
          behavior: "deny",
          message: answer.refusal ? JSON.stringify(answer.refusal) : "The user denied this action.",
        };
      },
      stderr: (text) => emit({ type: "diagnostic", text: text.slice(-2000) }),
    },
  });
  host.stopAgent=()=>{
    const children=subagents.cancel();
    if(!children.length)return controller.abort();
    const timer=setTimeout(()=>controller.abort(),STOP_CHILDREN_MS);
    void Promise.allSettled(children.map(id=>q.stopTask(id))).then(()=>{clearTimeout(timer);controller.abort();});
  };
  let lastContextMessage = null;
  let contextModels = {};
  let compacting = false;
  const compactStatus = (value: boolean) => { if (compacting === value) return; compacting = value; emit({type:"activity",text:value?t("Optimizing the chat…","대화 최적화 중"):t("Chat optimization ended","대화 최적화 종료"),detail:value?"t2e:compaction:start":"t2e:compaction:end"}); };
  if (prompt.trim() === "/compact") compactStatus(true);
  let streamText = "",
    streamId = "",
    lastEmit = 0;
  try {
  for await (const message of q as AsyncIterable<EngineMessage>) {
    clearTimeout(endingTimer);
    background.observe(message);
    subagents.observe(message);
    if(!host.stopped && background.takeContinuation()) {
      if(!awaiting.size) {
        const uuid=randomUUID();
        internalInputs.add(uuid);awaiting.add(uuid);submitted.add(uuid);latestInputId=uuid;
        inputs.push({type:'user',uuid,message:{role:'user',content:backgroundCompletionPrompt},parent_tool_use_id:null});
        wake?.();
      }
      emit({type:'activity',text:t('Checking background results…','백그라운드 결과 확인 중'),detail:'t2e:background:verifying'});
    }
    const echoes=[...(message.user_message_uuids||[message.user_message_uuid])];
    for(const uuid of echoes){
      const received=awaiting.delete(uuid);
      if(received && uuid===initialInputId && (config.conversationHistory || config.contextUpdate) && !prompt.trim().startsWith('/')) emit({type:"context_received"});
      if(received&&!internalInputs.has(uuid))steerAck("remote-"+uuid,"received");
    }
    const foreignTurn=echoes.some(Boolean)&&!echoes.some(id=>submitted.has(id));
    if (message.type === "system" && message.subtype === "init")
      emit({
        type: "configuration",
        model: message.model,
        effort: config.effort || "default",
      });
    if (message.type === "system" && message.subtype === "status") compactStatus(message.status === "compacting");
    if (message.type === "system" && message.subtype === "compact_boundary") {
      compactStatus(false);
      lastContextMessage = null;
      emit({type:"compaction",data:message.compact_metadata || {}});
      emit({type:"activity",text:t("Chat compacted","대화 압축 완료"),detail:JSON.stringify(message.compact_metadata || {})});
    }
    if (message.session_id) emit({ type: "session", id: message.session_id });
    if (message.type === "stream_event" && !awaiting.has(initialInputId) && !foreignTurn) {
      const event = message.event;
      if (event.type === "message_start") {
        streamText = "";
        streamId = event.message.id;
        lastEmit = 0;
      }
      if (
        event.type === "content_block_delta" &&
        event.delta?.type === "text_delta"
      ) {
        streamText += event.delta.text;
        if (Date.now() - lastEmit > 120) {
          emit({ type: "message", id: streamId, text: streamText });
          lastEmit = Date.now();
        }
      }
    }
    if (message.type === "assistant" && !awaiting.has(initialInputId) && !foreignTurn) {
      if (!message.parent_tool_use_id) {
        lastContextMessage = message.message;
        if (message.message.model && !message.message.model.startsWith("<"))
          emit({type:"configuration",model:message.message.model,effort:config.effort || "default"});
        emit({type:"usage",data:{context:claudeContext(lastContextMessage,contextModels)}});
      }
      const text = message.message.content
        .filter((c: EngineMessage) => c.type === "text")
        .map((c: EngineMessage) => c.text)
        .join("\n");
      if (text) emit({ type: "message", id: message.message.id, text });
      if (text && !message.parent_tool_use_id) runApprovals.noteProgress(text);
      for (const block of message.message.content)
        if (block.type === "tool_use")
          emit({
            type: "activity",
            text: block.name,
            detail: JSON.stringify(block.input).slice(0, 10000),
          });
    }
    if (message.type === "result") {
      if(!host.stopped&&((!message.is_error&&(awaiting.size||foreignTurn))||isSupersededClaudeResult(message,{initialInputId,latestInputId,awaiting,submitted}))){
        endingTimer=setTimeout(()=>finish("failed",t("Couldn't confirm that the request finished. Check the chat, then ask again to continue.","요청의 처리 완료를 확인하지 못했어요. 대화를 확인한 뒤 이어서 요청해 주세요.")),120000);
        continue;
      }
      contextModels = message.modelUsage || {};
      emit({ type: "usage", data: {...message.usage,context:claudeContext(lastContextMessage,contextModels)} });
      if(!host.stopped && background.hold(message)) {
        emit({type:'activity',text:t('Background tasks in progress: {count}','백그라운드 작업 {count}개 진행 중',{count:background.tasks.size}),detail:'t2e:background:waiting'});
        continue;
      }
      subagents.cancel();
      if (message.result) emit({ type: "result", text: message.result });
      finish(
        host.stopped ? "stopped" : message.is_error ? "failed" : "completed",
        message.errors?.join("\n") || (message.is_error && typeof message.result === "string" ? message.result : undefined),
      );
    }
  }
  } finally {
    if (!host.finished) subagents.cancel();
  }
  if (!host.finished)
    finish(
      host.stopped ? "stopped" : "failed",
      t("The runner exited without a result.", "실행기가 완료 결과 없이 종료되었습니다."),
      host.stopped ? undefined : "execution_interrupted",
    );
}
