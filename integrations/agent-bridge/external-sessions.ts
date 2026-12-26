import {isProvider,runners} from './runners.ts';
import type {Provider} from './runners.ts';
import {listSessions,getSessionInfo,getSessionMessages} from '@anthropic-ai/claude-agent-sdk';
import {spawn,execFileSync} from 'node:child_process';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {createInterface} from 'node:readline';
import {codexStorage} from './codex-storage.ts';
import {recoverClaudeHistory,claudeStartFolder} from './claude-history.ts';

function externalEnv(stripKey: 'CLAUDE_CONFIG_DIR' | 'CODEX_HOME'): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env[stripKey];
  return env;
}

async function withExternalClaudeEnv<T>(fn: () => Promise<T>): Promise<T> {
  const prev = process.env.CLAUDE_CONFIG_DIR;
  delete process.env.CLAUDE_CONFIG_DIR;
  try {
    return await fn();
  } finally {
    if (prev === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = prev;
  }
}

import type {HistoryMessage, RunConfig} from './types.ts';

interface Part { type: string; text?: string }
type Content = string | Part[] | undefined;
interface ClaudeRow { type: string; uuid: string; isCompactSummary?: boolean; message?: {id?: string; content?: Content; stop_reason?: string; model?: string} }
interface CodexItem { type: string; id: string; content?: Content; text?: string }
interface CodexThread { id: string; name?: string; preview?: string; cwd?: string; updatedAt: number; model?: string; reasoningEffort?: string; turns?: Array<{status?: string; items?: CodexItem[]}> }
interface ClaudeSessionInfo { sessionId: string; customTitle?: string; summary?: string; firstPrompt?: string; cwd?: string; lastModified: number }
interface ExternalConfig extends RunConfig {
  action?: string;
  search?: string;
  cursor?: string | number | null;
  historyAnchorIds?: unknown;
  displayOnly?: boolean;
  ownedStoppedAt?: string;
}
type CodexRequest = (method: string, params: unknown) => Promise<any>;
interface Pending { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }

const uuid=/^[0-9a-f]{8}-[0-9a-f-]{27,}$/i;
const textContent=(content: Content)=>typeof content==='string'?content:Array.isArray(content)?content.filter(c=>c.type==='text'||c.type==='input_text'||c.type==='output_text').map(c=>c.text||'').join('\n'):'';
export function claudeMessages(rows: ClaudeRow[]): HistoryMessage[]{return rows.filter(m=>!m.isCompactSummary).map(m=>({id:m.type==='assistant'?(m.message?.id||m.uuid):m.uuid,role:m.type,text:textContent(m.message?.content),attachments:[]})).filter(m=>['user','assistant'].includes(m.role)&&m.text.trim());}
export function codexMessages(thread: Pick<CodexThread,'turns'>): HistoryMessage[]{return (thread.turns||[]).flatMap(t=>(t.items||[]).flatMap((i): HistoryMessage[]=>i.type==='userMessage'?[{id:i.id,role:'user',text:textContent(i.content),attachments:[]}]:i.type==='agentMessage'?[{id:i.id,role:'assistant',text:i.text||'',attachments:[]}]:[])).filter(m=>m.text.trim());}
export function anchoredWindow(messages: HistoryMessage[],anchors: string[]){
 const known=new Set(anchors),index=messages.findLastIndex(m=>known.has(m.id));
 if(index<0)return {messages:messages.slice(-200),historyTruncated:messages.length>200};
 return {messages:messages.slice(index,index+2001),historyTruncated:messages.length>index+2001};
}
function processBusy(id: string): boolean{try{return execFileSync('/bin/ps',['-axo','command='],{encoding:'utf8',maxBuffer:8*1024*1024}).split('\n').some(line=>line.includes(id)&&/(?:claude|codex).*\b(?:resume|--resume)\b/.test(line));}catch{return true;}}
export function externalBusy({processRunning,incomplete,modifiedAt,ownedStoppedAt}: {processRunning?: boolean; incomplete?: boolean; modifiedAt: number | string; ownedStoppedAt?: string}): boolean{
 const stopped=Date.parse(ownedStoppedAt ?? ''), modified=typeof modifiedAt==='number'?modifiedAt:Date.parse(modifiedAt);
 const stoppedOwnRun=Number.isFinite(stopped)&&Number.isFinite(modified)&&modified<=stopped&&stopped<=Date.now();
 return !!processRunning || (!!incomplete&&!stoppedOwnRun);
}
function claudeMeta(s: ClaudeSessionInfo){return {id:s.sessionId,provider:'claude',title:(s.customTitle||s.summary||s.firstPrompt||'Untitled chat').slice(0,200),cwd:s.cwd||'',updatedAt:new Date(s.lastModified).toISOString(),model:null,effort:null};}
function codexMeta(s: CodexThread){return {id:s.id,provider:'codex',title:(s.name||s.preview||'Untitled chat').slice(0,200),cwd:s.cwd||'',updatedAt:new Date(s.updatedAt*1000).toISOString(),model:s.model||null,effort:s.reasoningEffort||null};}
export async function codexClient<T>(binary: string,fn: (request: CodexRequest) => Promise<T>,env: NodeJS.ProcessEnv=process.env): Promise<T>{
 const child=spawn(binary,['app-server'],{stdio:['pipe','pipe','ignore'],env:{...env,OTEL_SDK_DISABLED:'true'}});
 const pending=new Map<number, Pending>();let seq=0;const lines=createInterface({input:child.stdout});
 const rejectAll=(e: Error)=>{for(const p of pending.values()){clearTimeout(p.timer);p.reject(e)}pending.clear()};
 child.on('error',rejectAll);child.on('exit',()=>rejectAll(new Error('The Codex session lookup connection closed.')));
 lines.on('line',line=>{let m;try{m=JSON.parse(line)}catch{return}const p=pending.get(m.id);if(!p)return;pending.delete(m.id);clearTimeout(p.timer);m.error?p.reject(new Error(m.error.message)):p.resolve(m.result)});
 const request: CodexRequest=(method,params)=>new Promise((resolve,reject)=>{const id=++seq;const timer=setTimeout(()=>{pending.delete(id);reject(new Error('The session lookup timed out.'))},20000);pending.set(id,{resolve,reject,timer});child.stdin.write(JSON.stringify({id,method,params})+'\n')});
 try{await request('initialize',{clientInfo:{name:'t2e_session_browser',version:'1.0.0'},capabilities:{experimentalApi:true}});child.stdin.write(JSON.stringify({method:'initialized',params:{}})+'\n');return await fn(request)}finally{rejectAll(new Error('The session lookup ended.'));lines.close();child.kill();}
}
type Reader=(config: ExternalConfig,action: string | undefined,sessionId: string)=>Promise<unknown>;
const readers: Partial<Record<Provider,Reader>>={
 claude:(config,action,sessionId)=>withExternalClaudeEnv(async()=>{
  const personalRoot=join(homedir(),'.claude');
  if(action==='list'){
   const q=(config.search||'').trim().toLocaleLowerCase();const offset=Math.max(0,Number(config.cursor)||0);
   const all=((await listSessions(config.cwd?{dir:config.cwd}:{})) as ClaudeSessionInfo[]).map(claudeMeta).filter(s=>s.cwd&&(!q||s.title.toLocaleLowerCase().includes(q))).sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt));
   return {sessions:all.slice(offset,offset+50),cursor:offset+50<all.length?String(offset+50):null};
  }
  const info=await getSessionInfo(sessionId) as ClaudeSessionInfo | undefined;if(!info)throw new Error('The original Claude Code chat was not found.');
  const rows=await getSessionMessages(sessionId) as unknown as ClaudeRow[];const last=rows.at(-1);const messages=claudeMessages(rows);
  const anchors=Array.isArray(config.historyAnchorIds)?(config.historyAnchorIds as unknown[]).filter((id): id is string=>typeof id==='string').slice(-2000):[];
  const recovered=anchors.length&&!messages.some(m=>anchors.includes(m.id))&&info.cwd?await recoverClaudeHistory({sessionId,cwd:info.cwd,tip:last?.uuid,anchors,root:personalRoot}):null;
  const window=recovered||anchoredWindow(messages,anchors);
  const recentIncomplete=Date.now()-info.lastModified<120000&&!!last&&(last.type==='user'||last.message?.stop_reason==='tool_use');
  return {...claudeMeta(info),startFolder:await claudeStartFolder(sessionId,personalRoot),model:[...rows].reverse().find(m=>m.type==='assistant')?.message?.model||null,...window,busy:externalBusy({processRunning:!config.displayOnly&&processBusy(sessionId),incomplete:recentIncomplete,modifiedAt:info.lastModified,ownedStoppedAt:config.ownedStoppedAt})};
 }),
 codex:async(config,action,sessionId)=>{
  const storage=codexStorage(config);
  const privateThread=action==='read'?storage.lookup(sessionId):null;
  const targetId=privateThread?.id||sessionId;
  return codexClient(config.codexPath||'codex',async request=>{
   if(action==='list'){
    const page=await request('thread/list',{limit:50,cursor:config.cursor||null,searchTerm:(config.search||'').trim()||null,cwd:config.cwd||null,sortKey:'updated_at',modelProviders:[],sourceKinds:['cli','vscode','exec','appServer','unknown']});
    return {sessions:(page.data as CodexThread[]).map(codexMeta),cursor:page.nextCursor||null};
   }
   const {thread}: {thread: CodexThread}=await request('thread/read',{threadId:targetId,includeTurns:false});
   const page=await request('thread/turns/list',{threadId:targetId,limit:100,sortDirection:'desc',itemsView:'full'});
   thread.turns=page.data.slice().reverse();
   const messages=codexMessages(thread);
   return {...codexMeta(thread),messages:messages.slice(-200),historyTruncated:!!page.nextCursor||messages.length>200,busy:externalBusy({processRunning:!config.displayOnly&&processBusy(targetId),incomplete:thread.turns?.at(-1)?.status==='inProgress',modifiedAt:thread.updatedAt*1000,ownedStoppedAt:config.ownedStoppedAt})};
  },privateThread?storage.env:externalEnv('CODEX_HOME'));
 },
};
export async function externalSessions(config: ExternalConfig){
 const {provider,action}=config,sessionId=config.sessionId ?? '';
 const read=isProvider(provider)&&runners[provider].externalHistory?readers[provider]:undefined;
 if(!read||!['list','read'].includes(action ?? ''))throw new Error('The session lookup request is not valid.');
 if(action==='read'&&!uuid.test(sessionId))throw new Error('The session ID is not valid.');
 return read(config,action,sessionId);
}
