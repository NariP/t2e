import type {SkillTag} from './types.ts';
import {text as t} from './language.ts';
import {pathToFileURL} from 'node:url';

import {toolContent} from './tool-content.ts';
import {executionApproval} from './execution-approval.ts';
import {answerElicitation} from './codex-elicitation.ts';
import {runApprovals} from './run-grants.ts';
import {rateLimited, RATE_WAIT_MS} from './limit-detect.ts';
import {runners} from './runners.ts';
import {codexPermissions} from './codex-permissions.ts';
import {codexStorage,openPrivateThread} from './codex-storage.ts';
import {contextPrompt,toolNoticeNeeded} from "./context.ts";
import {createHash} from "node:crypto";
import {dynamicTool} from './app-tools.ts';
import {attachmentText, codexImages} from "./attachments.ts";
import {spawn} from "node:child_process";
import { createInterface } from "node:readline";
import type {EngineMessage, RunHost} from './run-host.ts';
const imageLink = (path: string) => pathToFileURL(path).href.replaceAll("(", "%28").replaceAll(")", "%29");

const detail = (value: unknown) => JSON.stringify(value ?? {}).slice(0, 10000);
function parsed(input: unknown): unknown {
  if (typeof input !== "string") return input;
  try { return JSON.parse(input); } catch { return input; }
}
export function toolActivity(call: {action?: unknown; input?: unknown} = {}) {
  return {type: "activity", text: `mcp__t2e__${String(call.action ?? "")}`, detail: detail(parsed(call.input))};
}
export function itemActivity(item: EngineMessage | undefined) {
  switch (item?.type) {
    case "mcpToolCall":
      return {type: "activity", text: `mcp__${item.server}__${item.tool}`, detail: detail(item.arguments)};
    case "collabAgentToolCall":
    case "collabToolCall":
      return {type: "activity", text: "Agent", detail: detail({tool: item.tool, prompt: item.prompt ?? "", agents: item.receiverThreadIds ?? []})};
    case "webSearch":
      return {type: "activity", text: "WebSearch", detail: detail({query: item.query ?? ""})};
    default:
      return undefined;
  }
}

export async function runCodex(host: RunHost) {
  const {emit,appTool,steerAck,finish,ask,fullContext,cleanEnv}=host;
  const config=host.config;
  const storage=codexStorage(config,cleanEnv());
  const child = spawn(config.codexPath ?? "codex", [...runners.codex.compaction.args(), "app-server"], {
    cwd: config.cwd,
    env: storage.env,
    stdio: ["pipe", "pipe", "pipe"],
  });
  host.cleanup = () => child.kill();
  const requests = new Map<number, {resolve: (value: any) => void; reject: (error: Error) => void; timer: NodeJS.Timeout}>();
  const patches = new Map<string, string[]>();
  let seq = 0,
    threadId: string | undefined,
    turnId: string | undefined;
  const send = (value: unknown) => child.stdin.write(JSON.stringify(value) + "\n");
  function request(method: string, params: unknown): Promise<any> {
    const id = ++seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        requests.delete(id);
        reject(new Error(t("{method}: the response timed out.", "{method}: 응답 시간이 초과되었습니다.", { method })));
      }, 60000);
      requests.set(id, { resolve, reject, timer });
      send({ id, method, params });
    });
  }
  host.stopAgent = () => {
    if (threadId && turnId)
      request("turn/interrupt", { threadId, turnId }).catch(() => {});
    setTimeout(() => child.kill(), 500);
  };
  child.stderr.on("data", (data) =>
    emit({ type: "diagnostic", text: String(data).slice(-2000) }),
  );
  child.on("error", (err) => finish("failed", err.message));
  child.on("exit", (code, signal) => {
    const killed = !!signal || !code || code >= 128;
    for (const r of requests.values()) {
      clearTimeout(r.timer);
      r.reject(new Error(t("The Codex runner exited.", "Codex 실행기가 종료되었습니다.")));
    }
    if (!host.finished)
      finish(
        host.stopped ? "stopped" : "failed",
        t("The Codex runner exited without a result.", "Codex 실행기가 완료 결과 없이 종료되었습니다."),
        killed && !host.stopped ? "execution_interrupted" : undefined,
      );
  });
  async function codexSkillInputs(prompt: string,tagged: SkillTag[]=[]){
    const match=prompt.trim().match(/^\$([^\s]+)/);
    if(!match&&!tagged.length)return [];
    const inventory=await request("skills/list",{cwds:[config.cwd]});
    const installed: EngineMessage[]=inventory.data.flatMap((row: EngineMessage)=>row.skills||[]).filter((s: EngineMessage)=>s.enabled!==false&&s.path);
    const leading=match&&installed.find(s=>s.name===match[1]);
    if(match&&!leading)throw new Error(t("This skill isn't available in this project. Refresh the list.", "이 프로젝트에서 사용할 수 있는 스킬이 아닙니다. 목록을 새로고침해 주세요."));
    const names=new Set([...(leading?[leading.name]:[]),...tagged.map(t=>t.name)]);
    return installed.filter(s=>names.has(s.name)).map(s=>({type:"skill",name:s.name,path:s.path}));
  }
  host.acceptInput=async packet=>{
    if(!threadId||!turnId){steerAck(packet.id,"defer");return}
    try{
      await request("turn/steer",{threadId,expectedTurnId:turnId,input:[
        ...await codexSkillInputs(packet.prompt,packet.skills),...codexImages(packet.attachments),{type:"text",text:attachmentText(packet.prompt,packet.attachments),text_elements:[]}
      ]});
      steerAck(packet.id,"received");
    }catch(error){steerAck(packet.id,(error as {rpcRejected?: boolean}).rpcRejected?"defer":"uncertain")}
  };
  const texts = new Map();
  let lastTextEmit = 0;
  let rateTimer: NodeJS.Timeout | null = null;
  createInterface({ input: child.stdout }).on("line", async (line) => {
    let m;
    try {
      m = JSON.parse(line);
    } catch {
      return;
    }
    if (m.id !== undefined && !m.method) {
      const r = requests.get(m.id);
      if (r) {
        requests.delete(m.id);
        clearTimeout(r.timer);
        m.error ? r.reject(Object.assign(new Error(m.error.message),{rpcRejected:true})) : r.resolve(m.result);
      }
      return;
    }
    const p = m.params || {};
    if (m.id !== undefined && m.method) {
      try {
        if (
          [
            "item/commandExecution/requestApproval",
            "item/fileChange/requestApproval",
          ].includes(m.method)
        ) {
          const paths = patches.get(p.itemId);
          const decision = await executionApproval(
            config, ask, m.method, paths ? { ...p, paths } : p,
            m.method.includes("commandExecution")
              ? t("Approve a command", "명령 실행 승인")
              : t("Approve a file change", "파일 변경 승인"),
            [...texts.values()].at(-1) ?? "",
          );
          send({
            id: m.id,
            result: { decision },
          });
        } else if (m.method === "item/tool/call" && p.tool === "t2e") {
          emit(toolActivity(p.arguments));
          const value=await appTool(p.arguments);send({id:m.id,result:{success:!value.error,contentItems:toolContent(value,'codex')}});
        } else if (m.method === "item/tool/requestUserInput") {
          const answer = await ask(
            "question",
            "Needs your answer",
            "",
            p.questions,
          );
          const answers = Object.fromEntries(
            (p.questions || []).map((q: EngineMessage) => [
              q.id,
              {
                answers: [
                  answer.answers?.[q.id] || "The user canceled the answer.",
                ],
              },
            ]),
          );
          send({ id: m.id, result: { answers } });
        } else if (m.method === "mcpServer/elicitation/request") {
          emit({ type: "activity", text: t("Connector confirmation request", "커넥터 확인 요청"), detail: JSON.stringify(p).slice(0, 4000) });
          send({ id: m.id, result: await answerElicitation(ask, p) });
        } else {
          send({
            id: m.id,
            error: {
              code: -32601,
              message: "T2E does not support this request yet.",
            },
          });
          emit({
            type: "activity",
            text: t("Denied an unsupported approval request.", "지원하지 않는 승인 요청을 거절했습니다."),
            detail: m.method,
          });
        }
      } catch (e) {
        finish("failed", String(e));
      }
      return;
    }
    if (m.method === "item/agentMessage/delta") {
      const first = !texts.has(p.itemId);
      const text = (texts.get(p.itemId) || "") + p.delta;
      texts.set(p.itemId, text);
      runApprovals.noteProgress(text);
      if (first || Date.now() - lastTextEmit > 120) {
        emit({ type: "message", id: p.itemId, text });
        lastTextEmit = Date.now();
      }
    }
    if (m.method === "item/completed") {
      const i = p.item;
      const logged = itemActivity(i);
      if (i?.type === "agentMessage")
        emit({ type: "message", id: i.id, text: i.text });
      else if (i?.type === "imageGeneration" && typeof i.savedPath === "string")
        emit({ type: "message", id: i.id, text: t("![Image]({link})", "![이미지]({link})", { link: imageLink(i.savedPath) }) });
      else if (i?.type === "contextCompaction") {if(threadId)storage.update(threadId,{toolNotice:undefined});emit({type:"activity",text:t("Chat optimized","대화 최적화 완료"),detail:"t2e:compaction:end"});emit({type:"compaction",data:{provider:"codex"}});emit({type:"activity",text:t("Chat compacted","대화 압축 완료"),detail:"Codex contextCompaction"});}
      else if (i?.type === "commandExecution")
        emit({
          type: "activity",
          commandId: i.id,
          text: i.command,
          detail: (i.aggregatedOutput || "").slice(-16000),
        });
      else if (logged)
        emit(logged);
      else if (i?.type === "fileChange")
        emit({
          type: "activity",
          kind: "file_change",
          text: t("File change", "파일 변경"),
          detail: JSON.stringify(i.changes).slice(0, 16000),
        });
    }
    if (m.method === "item/started" && p.item?.type === "fileChange")
      patches.set(p.item.id, (p.item.changes || []).flatMap((c: EngineMessage) => [c.path, c.kind?.move_path]).filter((path: unknown) => typeof path === "string" && path));
    if (m.method === "item/completed") patches.delete(p.item?.id);
    if (m.method === "item/started" && p.item?.type === "contextCompaction")
      emit({type:"activity",text:t("Optimizing the chat…","대화 최적화 중"),detail:"t2e:compaction:start"});
    if (m.method === "item/started" && p.item?.type === "commandExecution")
      emit({ type: "activity", commandId: p.item.id, text: p.item.command, detail: "t2e:command:start" });
    if (m.method === "thread/tokenUsage/updated")
      emit({ type: "usage", data: p.tokenUsage });
    if (m.method === "turn/started") turnId = p.turn.id;
    if (m.method === "turn/completed") {
      const status =
        host.stopped || p.turn.status === "interrupted"
          ? "stopped"
          : p.turn.status === "completed"
            ? "completed"
            : "failed";
      finish(status, p.turn.error?.message);
      child.kill();
    }
    if (m.method === "error" && !p.willRetry)
      emit({ type: "activity", text: t("Run error", "실행 오류"), detail: p.error?.message });
    if (m.method === "error" && p.willRetry && rateLimited(p.error?.message, p.error?.additionalDetails)) {
      emit({ type: "activity", text: t("Waiting out a rate limit…", "사용량 제한으로 대기 중"), detail: p.error?.message });
      if (!rateTimer) rateTimer = setTimeout(() => { finish("failed", t("Codex rate limit (429): the wait is long, so the task moves to another runner.", "Codex rate limit (429): 대기가 길어 다른 실행기로 넘겨요.")); child.kill(); }, RATE_WAIT_MS);
    } else if (rateTimer && m.method !== "error") { clearTimeout(rateTimer); rateTimer = null; }
  });
  await request("initialize", {
    clientInfo: { name: "t2e", title: "T2E", version: "0.1.0" },
    capabilities: { experimentalApi: true, requestAttestation: false },
  });
  send({ method: "initialized", params: {} });
  const auth = await request("account/read", { refreshToken: false });
  if (auth.account?.type !== "chatgpt") {
    child.kill();
    throw new Error(
      t("Sign in to Codex with a ChatGPT subscription. T2E doesn't run with an API key.", "Codex에서 ChatGPT 구독으로 로그인해 주세요. API 키로는 실행하지 않습니다."),
    );
  }
  if (config.limits) {
    const data = await request("account/rateLimits/read", {});
    emit({type:"limits",data});finish("completed");return;
  }
  if (config.capabilities) {
    const skills = await request("skills/list", { cwds: [config.cwd], forceReload: true });
    const servers = [];
    const notes = [];
    let cursor = null;
    try {
      do {
        const page = await request("mcpServerStatus/list", { cursor, limit: 100, detail: "toolsAndAuthOnly" });
        servers.push(...page.data.map((server: EngineMessage) => ({ name: server.name, status: server.authStatus || "unknown", tools: Object.values(server.tools || {}).map((t: EngineMessage) => ({ name: t.name, description: t.description || "" })) })));
        cursor = page.nextCursor;
      } while (cursor);
    } catch { notes.push(t("Couldn't load the MCP list. Only skills are shown.", "MCP 목록 조회에 실패했습니다. 스킬 목록만 표시합니다.")); }
    const entries = skills.data.flatMap((row: EngineMessage) => row.skills || []);
    emit({ type: "capabilities", data: {
      provider: "codex", fetchedAt: new Date().toISOString(),
      commands: entries.map((skill: EngineMessage) => ({ name: skill.name, description: skill.description || "", insert: `$${skill.name} `, kind: "skill", enabled: skill.enabled !== false })),
      servers, agents: [], note: [t("Use a Codex skill as $name. CLI-only /commands don't run from this input.", "Codex 스킬은 $이름으로 사용합니다. CLI 전용 /명령은 이 입력창에서 실행하지 않습니다."), ...notes].join(" "),
    }});
    finish("completed"); return;
  }
  if (config.catalog) {
    let models = [],
      cursor = null;
    do {
      const list = await request("model/list", {
        limit: 100,
        includeHidden: false,
        cursor,
      });
      models.push(...list.data);
      cursor = list.nextCursor;
    } while (cursor);
    emit({
      type: "catalog",
      models: models.map((m) => ({
        id: m.model,
        name: m.displayName,
        efforts: m.supportedReasoningEfforts.map((e: EngineMessage) => e.reasoningEffort),
        description: m.description,
      })),
    });
    finish("completed");
    child.kill();
    return;
  }
  const prompt = config.prompt ?? "";
  const compact = prompt.trim() === "/compact";
  if (compact && !config.resume) throw new Error(t("Choose an existing chat to compact.", "압축할 기존 대화를 선택하세요."));
  if (!compact && prompt.trim().startsWith("/")) throw new Error(t("Codex /commands aren't supported here. Choose a $command from the skill list or use the model picker.", "Codex의 /명령은 여기서 지원하지 않습니다. 스킬 목록에서 $명령을 선택하거나 모델 선택창을 이용해 주세요."));
  emit({type:"context_policy",revision:config.contextRevision,injectedChars:(config.contextUpdate||"").length});
  const permissions = codexPermissions(config);
  const params = {
    ...(config.model ? { model: config.model } : {}),
    cwd: config.cwd,
    modelProvider: "openai",
    developerInstructions: fullContext(),
    approvalPolicy: permissions.approvalPolicy,
    approvalsReviewer: "user",
    sandbox: permissions.sandbox,
  };
  const offered = config.appTools && !config.readOnly;
  const toolDigest = offered ? createHash("sha256").update(JSON.stringify(dynamicTool())).digest("hex") : "";
  const toolNotice = Boolean(config.resume && offered && toolNoticeNeeded(storage.lookup(config.resume), toolDigest));
  const result = await openPrivateThread({storage,request,resume:config.resume,
    params:{...params,...(!config.resume && offered ? {dynamicTools:[dynamicTool()]} : {})},
  });
  if (!config.resume && offered) storage.update(result.thread.id, {tools: toolDigest});
  emit({
    type: "configuration",
    model: result.model,
    effort: config.effort || result.reasoningEffort || "default",
  });
  threadId = result.thread.id;
  emit({ type: "session", id: threadId, storage: "t2e-private" });
  if (compact) {
    emit({type:"activity",text:t("Optimizing the chat…","대화 최적화 중"),detail:"t2e:compaction:start"});
    await request("thread/compact/start",{threadId});
    return;
  }
  const skillInputs = await codexSkillInputs(prompt, config.skills);
  const turn = await request("turn/start", {
    ...(config.model ? { model: config.model } : {}),
    ...(config.effort ? { effort: config.effort } : {}),
    threadId,
    input: [
      ...skillInputs,
      ...codexImages(config.attachments),
      {
        type: "text",
        text: attachmentText(contextPrompt(config,{toolNotice}),config.attachments),
        text_elements: [],
      },
    ],
    cwd: config.cwd,
    approvalPolicy: permissions.approvalPolicy,
    approvalsReviewer: "user",
    sandboxPolicy: permissions.sandboxPolicy,
  });
  turnId = turn.turn.id;
  if (toolNotice) storage.update(threadId, {toolNotice: toolDigest});
  if((config.conversationHistory || config.contextUpdate) && !prompt.trim().startsWith('/')) emit({type:"context_received"});
}
