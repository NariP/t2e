import sentences from './dev-servers.generated.json' with {type:'json'};
import {spawn,execFileSync} from 'node:child_process';
import {mkdirSync,readFileSync,writeFileSync,readdirSync,renameSync,openSync,closeSync,rmSync,realpathSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID,createHash} from 'node:crypto';
import type {ChildProcess} from 'node:child_process';
import type {RunConfig} from './types.ts';
import {showIn,text as t} from './language.ts';

interface ServerRecord {
  id: string;
  key: string;
  sessionId: string;
  label: string;
  cwd: string;
  pid?: number;
  identity: string;
  startedAt: string;
  exitCode?: number;
}
interface ServerRequest {
  action: 'list' | 'start' | 'stop' | 'remove' | 'purge' | 'serve';
  root: string;
  sessionId: string;
  id: string;
  command: string;
  cwd: string;
  callerCwd?: boolean;
  language?: string;
  languagePack?: Record<string, string>;
}

const self=fileURLToPath(import.meta.url);
const startedAsHelper=(entry: string | undefined)=>{if(!entry)return false;try{return realpathSync(entry)===realpathSync(self);}catch{return false;}};
const sleep=(ms: number)=>new Promise<void>(r=>setTimeout(r,ms));
const quote=(s: string)=>"'"+s.replaceAll("'","'\\''")+"'";
export function serverCommand(command: unknown,cwd: string,seen=new Set<string>()): {label: string; cwd: string} | null{
 if(typeof command!=='string'||command.length>16000||/[\n`;|]|\$\(/.test(command))return null;
 let text=command.trim();
 const cd=text.match(/^cd\s+(?:"([^"$]+)"|'([^']+)'|([^\s&]+))\s*&&\s*/);
 if(cd){cwd=resolve(cwd,cd[1]||cd[2]||cd[3]);text=text.slice(cd[0].length);}
 text=text.replace(/\s+>\s*[^\s]+(?:\s+2>&1)?\s*$/,'').trim();
 if(/[&<>]/.test(text))return null;
 text=text.replace(/^(?:[A-Za-z_][\w]*=(?:"[^"$]*"|'[^']*'|[^\s]+)\s+)*/, '');
 if(/^(?:(?:pnpm|npm|yarn|bun)\s+(?:exec\s+|x\s+)|npx\s+(?:-y\s+)?)?(?:next\s+dev|vite|astro\s+dev|nuxt\s+dev)(?:\s|$)/.test(text))return {label:/next\s+dev/.test(text)?'Next.js':t('Dev server','개발 서버'),cwd};
 if(/^python[23]?\s+-m\s+http\.server(?:\s|$)/.test(text))return {label:t('HTTP preview','HTTP 미리보기'),cwd};
 if(/^(?:next\s+start|react-scripts\s+start)(?:\s|$)/.test(text))return {label:t('Dev server','개발 서버'),cwd};
 const script=text.match(/^(?:npm\s+run|pnpm(?:\s+run)?|yarn(?:\s+run)?|bun\s+run)\s+([\w:.-]+)(?:\s|$)/);
 if(script&&!seen.has(script[1])&&seen.size<4){try{const body=JSON.parse(readFileSync(join(cwd,'package.json'),'utf8')).scripts?.[script[1]];if(serverCommand(body,cwd,new Set([...seen,script[1]])))return {label:t('{script} server','{script} 서버',{script:script[1]}),cwd};}catch{}}
 return null;
}
export function serverLaunch(command: unknown,cwd: string): {prefix: string; command: string} | null{
 if(typeof command!=='string')return null;
 if(serverCommand(command,cwd))return {prefix:'',command};
 if(typeof command!=='string'||command.length>16000||/[\n`]|\$\(/.test(command))return null;
 let quoteChar='',depth=0,last=-1;
 for(let i=0;i<command.length;i++){
  const c=command[i];
  if(c==='\\'&&quoteChar!=="'"){i++;continue;}
  if(quoteChar){if(c===quoteChar)quoteChar='';continue;}
  if(c==='"'||c==="'"){quoteChar=c;continue;}
  if(c==='(')depth++;else if(c===')'){if(--depth<0)return null;}
  else if(depth===0&&c==='&'&&command[i+1]==='&'){last=i;i++;}
  else if(c==='&'&&command[i-1]==='>'&&/[0-9]/.test(command[i+1]||''))continue;
  else if(depth===0&&(c===';'||c==='|'||c==='&'||c==='{'||c==='}'))return null;
 }
 if(quoteChar||depth||last<0)return null;
 const prefix=command.slice(0,last+2),tail=command.slice(last+2).trim();
 const cd=prefix.match(/^\s*cd\s+(?:"([^"$]+)"|'([^']+)'|([^\s&]+))\s*&&/);
 const dir=cd?resolve(cwd,cd[1]||cd[2]||cd[3]):cwd;
 return serverCommand(tail,dir)?{prefix,command:tail}:null;
}
export function managedServerHook(config: RunConfig,helper: string){
 return async (input: {tool_name?: string; tool_input?: {command?: unknown} | null; cwd?: string})=>{
  const args=input.tool_input;
  if(config.readOnly||input.tool_name!=='Bash'||!args)return {};
  const launch=serverLaunch(args.command,input.cwd||config.cwd||process.cwd());if(!launch)return {};
  const request={action:'start',root:config.devServerRoot,sessionId:config.sessionId,cwd:input.cwd||config.cwd,command:launch.command,callerCwd:Boolean(launch.prefix),language:config.language,languagePack:config.languagePack && Object.fromEntries(Object.entries(config.languagePack).filter(([key])=>sentences.includes(key)))};
  if(!request.root||!request.sessionId)return {};
  return {hookSpecificOutput:{hookEventName:'PreToolUse',updatedInput:{...args,command:`${launch.prefix} ${quote(process.execPath)} ${quote(helper)} ${quote(Buffer.from(JSON.stringify(request)).toString('base64'))}`.trim(),run_in_background:false},additionalContext:'T2E manages this development server separately. A running server does not keep the conversation running. Use dev_servers to list or stop it.'}};
 };
}
function fingerprint(pid: number | undefined): string{try{return execFileSync('/bin/ps',['-p',String(pid),'-o','stat=,lstart=,pgid='],{encoding:'utf8',timeout:1500}).trim().replace(/^([^ ]+) /, (_,stat)=>stat.includes('Z')?'ZOMBIE ': '');}catch{return '';}}
function live(r: ServerRecord): boolean{return typeof r.pid==='number'&&Number.isInteger(r.pid)&&r.pid>1&&Boolean(r.identity)&&fingerprint(r.pid)===r.identity;}
function save(root: string,r: ServerRecord){const file=join(root,r.id+'.json'),tmp=file+'.'+randomUUID();writeFileSync(tmp,JSON.stringify(r),{mode:0o600});renameSync(tmp,file);}
function records(root: string,sid: string): ServerRecord[]{try{return readdirSync(root).filter(n=>/^[\da-f-]+\.json$/.test(n)).flatMap(n=>{try{const r: ServerRecord=JSON.parse(readFileSync(join(root,n),'utf8'));return r.sessionId===sid?[r]:[];}catch{return [];}});}catch{return [];}}
function ports(r: ServerRecord): number[]{if(!live(r))return [];try{const out=execFileSync('/usr/sbin/lsof',['-nP','-a','-g',String(r.pid),'-iTCP','-sTCP:LISTEN','-Fn'],{encoding:'utf8',timeout:2000});return [...new Set([...out.matchAll(/^n.*:(\d+)$/gm)].map(m=>Number(m[1])))];}catch{return [];}}
function view(r: ServerRecord){const running=live(r);return {id:r.id,label:r.label,cwd:r.cwd,pid:r.pid,status:running?'running':r.exitCode&&r.exitCode!==0?'failed':'stopped',ports:running?ports(r):[],startedAt:r.startedAt};}
export async function manageServers(a: ServerRequest){
 if(!a.root||!a.sessionId||!['list','start','stop','remove','purge'].includes(a.action))throw Error(t('The server request is not valid.','서버 요청이 올바르지 않습니다.'));
 mkdirSync(a.root,{recursive:true,mode:0o700});
 if(a.action==='list')return records(a.root,a.sessionId).map(view);
 if(a.action==='purge'){const rows=records(a.root,a.sessionId);if(rows.some(live))throw Error(t('Stop the dev servers before you delete the chat.','개발 서버를 종료한 뒤 대화를 삭제하세요.'));for(const r of rows){rmSync(join(a.root,r.id+'.json'));rmSync(join(a.root,r.id+'.log'),{force:true});}return {removed:rows.length};}
 if(a.action==='stop'||a.action==='remove'){
  const r=records(a.root,a.sessionId).find(r=>r.id===a.id);if(!r)throw Error(t("This server doesn't belong to this chat.",'이 대화의 서버가 아닙니다.'));
  if(a.action==='remove'){if(live(r))throw Error(t('Stop the running server first.','실행 중인 서버는 먼저 종료하세요.'));rmSync(join(a.root,r.id+'.json'));rmSync(join(a.root,r.id+'.log'),{force:true});return {removed:true};}
  if(live(r)){process.kill(-(r.pid as number),'SIGTERM');for(let i=0;i<20&&live(r);i++)await sleep(100);if(live(r))throw Error(t("The server didn't stop. Check its status and try again.",'서버가 종료되지 않았어요. 상태를 확인하고 다시 시도하세요.'));}
  return view(r);
 }
 const parsed=serverCommand(a.command,a.cwd);if(!parsed)throw Error(t('Only a single dev server start command is supported. Use a regular terminal for builds and tests.','단일 개발 서버 실행 명령만 지원합니다. 빌드·테스트는 일반 터미널을 사용하세요.'));
 const key=createHash('sha256').update(a.sessionId+'\0'+a.cwd+'\0'+a.command).digest('hex');
 const lock=join(a.root,key+'.lock');
 try{mkdirSync(lock);}catch{throw Error(t('A start request for the same server is already in progress.','같은 서버의 시작 요청을 처리 중입니다.'));}
 try{
  const existing=records(a.root,a.sessionId).find(r=>r.key===key&&live(r));if(existing)return {...view(existing),reused:true};
  const id=randomUUID();const log=join(a.root,id+'.log');const fd=openSync(log,'a',0o600);
  let child: ChildProcess;try{child=spawn(process.execPath,[self,Buffer.from(JSON.stringify({action:'serve',language:a.language,languagePack:a.languagePack,root:a.root,id,command:a.command,cwd:a.cwd})).toString('base64')],{cwd:a.cwd,detached:true,stdio:['ignore',fd,fd]});}finally{closeSync(fd);}
  await new Promise((ok,fail)=>{child.once('spawn',ok);child.once('error',fail)});child.unref();
  const r: ServerRecord={id,key,sessionId:a.sessionId,label:parsed.label,cwd:parsed.cwd,pid:child.pid,identity:fingerprint(child.pid),startedAt:new Date().toISOString()};save(a.root,r);
  await sleep(250);return view(r);
 }finally{rmSync(lock,{recursive:true,force:true});}
}
async function serve(a: ServerRequest){
 const child=spawn('/bin/zsh',['-c',a.command],{cwd:a.cwd,stdio:['ignore','inherit','inherit']});
 child.once('error',()=>process.exit(1));
 child.once('exit',async code=>{
  for(let i=0;i<20;i++){try{const r=JSON.parse(readFileSync(join(a.root,a.id+'.json'),'utf8'));r.exitCode=code??1;save(a.root,r);break;}catch{await sleep(50);}}
  process.exit(code??1);
 });
}
if(process.argv[2]&&startedAsHelper(process.argv[1])){try{const a=JSON.parse(Buffer.from(process.argv[2]||'','base64').toString());showIn(a.language,a.languagePack);if(a.callerCwd)a.cwd=process.cwd();if(a.action==='serve')await serve(a);else process.stdout.write(JSON.stringify(await manageServers(a))+'\n');}catch(e){process.stderr.write((e instanceof Error?e.message:String(e))+'\n');process.exitCode=1;}}
