import {readFileSync} from 'node:fs';
import {isAbsolute,resolve,relative} from 'node:path';
import {tmpdir} from 'node:os';

export type AskKind = 'publish' | 'merge' | 'send' | 'delete-outside';
export interface Risk {
  risk: 'low' | 'high';
  reason: string;
  destroy?: boolean;
  ask?: AskKind;
}
export interface RiskOptions {
  cwd?: string;
  scriptsPath?: string;
  outward?: boolean;
  destroyOnly?: boolean;
  allowed?: string[];
  workDirs?: string[];
}
interface ToolInput {
  action?: unknown; operation?: unknown; op?: unknown;
  steps?: unknown; command?: unknown; input?: unknown; text?: unknown;
  name?: unknown; id?: unknown; url?: unknown;
}
interface ScriptStep { action?: string; input?: ToolInput; op?: string }
interface Script { name?: string; id?: string; steps?: Array<ScriptStep | null> }

const high=(reason: string,destroy=false): Risk=>destroy?{risk:'high',reason,destroy:true}:{risk:'high',reason};
const asks=(reason: string,key: AskKind): Risk=>({risk:'high',reason,ask:key});
const granted=new Set<string>();
export function grant(key?: string){if(key)granted.add(key)}
export function resetGrants(){granted.clear()}
const low: Risk={risk:'low',reason:''};

const alwaysHigh: Record<string, [reason: string, destroy?: boolean]>={
 generate:['유료 생성이에요'],
 journal_delete:['기록을 지워요',true],
 memory_delete:['기억을 지워요',true],
 script_save:['자동 실행 스크립트를 저장해요'],
 execution_policy:['실행 정책을 바꿔요',true],
};
const readOps=new Set(['list','status','get','read','logs','runs','show','view','search','query','inspect','describe','history','tabs','snapshot','find','screen','skills','publication_status','capabilities']);
const browserHigh: Record<string, string>={publish:'외부에 게시해요',evaluate:'페이지에서 임의 스크립트를 실행해요',upload:'파일을 내보내요'};

function opOf(input?: ToolInput | null){return String(input?.action??input?.operation??input?.op??'')}
function judged(r: Risk,options?: RiskOptions): Risk{
 if(r.risk==='high'&&r.ask&&(granted.has(r.ask)||(options?.allowed||[]).includes(r.ask)))return {risk:'low',reason:'',ask:r.ask};
 if(options?.outward===true){
  if(r.risk!=='high'||!r.ask)return low;
  return r;
 }
 return options?.destroyOnly===true&&r.risk==='high'&&!r.destroy?low:r;
}

export function classifyAppTool(action: string,input: ToolInput={},options: RiskOptions={}): Risk{return judged(appTool(action,input,options),options)}
function appTool(action: string | undefined,input: ToolInput={},options: RiskOptions={}): Risk{
 if(!action)return low;
 if(alwaysHigh[action])return high(...alwaysHigh[action]);
 const op=opOf(input);
 if(['deployments','cloud_releases','cloud_builds','github_actions'].includes(action))
  return !op||readOps.has(op)?low:high('배포나 운영 환경을 바꿔요');
 if(['playwright_browser','browser_control','agent_browser','browser','chrome_profile'].includes(action)){
  if(op==='publish')return asks(browserHigh.publish,'publish');
  if(browserHigh[op])return high(browserHigh[op]);
  if(op==='execute'&&Array.isArray(input.steps)&&(input.steps as Array<ScriptStep | null>).some(s=>!!s&&['upload','choose_files','evaluate'].includes(s.op ?? '')))return high('실행 단계에 파일 내보내기나 스크립트가 있어요');
  return low;
 }
 if(action==='settings'){
  if(typeof (input as {confirmToken?: unknown}).confirmToken==='string'&&(input as {confirmToken: string}).confirmToken.trim()!=='')return low;
  const changes=Array.isArray(input)?input:(input as {changes?: unknown}).changes;
  if(!Array.isArray(changes))return low;
  if(changes.length===0)return low;
  const backendApproved=changes.some(item=>{
   const key=typeof (item as {key?: unknown}|null)?.key==='string'?(item as {key: string}).key.trim():'';
   return key==='remote.enabled'||(key.startsWith('account.')&&key.endsWith('.organizations'));
  });
  return backendApproved?low:high('앱 설정을 바꿔요');
 }
 if(action==='google_calendar'){
  if(op==='delete')return high('일정을 지워요',true);
  return ['create','update'].includes(op)?high('일정을 바꿔요'):low;
 }
 if(action==='background_run'){
  const cmd=String(input.command??'');
  if(!cmd)return low;
  return shell(packageScript(options.cwd,cmd)??cmd,options.cwd);
 }
 if(action==='terminal'){
  const command=String(input.command??input.input??input.text??'');
  return command?shell(command,options.cwd):low;
 }
 if(action==='script_run'){
  const script=findScript(options.scriptsPath,input.name??input.id);
  if(!script)return high('등록되지 않은 스크립트예요');
  let first: Risk | null=null;
  for(const step of script.steps||[]){
   if(step?.action==='script_run')return high('스크립트 안에서 다른 스크립트를 불러요');
   const r=appTool(step?.action,step?.input||{},options);
   if(r.risk==='high'&&r.destroy)return high(`스크립트 단계: ${r.reason}`,true);
   if(r.risk==='high'&&!first)first=high(`스크립트 단계: ${r.reason}`);
  }
  return first||low;
 }
 return low;
}

function packageScript(cwd: string | undefined,name: string): string | null{
 if(!cwd||!name)return null;
 try{
  const pkg=JSON.parse(readFileSync(resolve(cwd,'package.json'),'utf8'));
  const body=pkg?.scripts?.[name];
  return typeof body==='string'&&body.trim()?body:null;
 }catch{return null}
}
function findScript(path: string | undefined,key: unknown): Script | null{
 if(!path||!key)return null;
 try{const rows=JSON.parse(readFileSync(path,'utf8'));return ((Array.isArray(rows)?rows:[]) as Array<Script | null>).find(s=>!!s&&(s.name===key||s.id===key))||null}catch{return null}
}

const safeRemoveTargets=/(^|\/)(node_modules|dist|build|target|\.cache|\.next|\.turbo|coverage|tmp)(\/|$)/;
const shellRules: Array<[pattern: RegExp, reason: string, destroy?: boolean, ask?: AskKind]>=[
 [/\bgit\s+push\b/,'원격 저장소로 보내요'],
 [/\bgit\s+reset\s+--hard\b/,'변경을 되돌릴 수 없게 버려요',true],
 [/\bgit\s+clean\s+-[a-z]*f/,'추적하지 않는 파일을 지워요',true],
 [/\bgit\s+branch\s+-D\b/,'브랜치를 지워요',true],
 [/\b(npm|pnpm|yarn)\s+publish\b|\bcargo\s+publish\b/,'패키지를 게시해요'],
 [/\bgh\s+(release\s+delete|repo\s+delete)\b/,'GitHub에서 지워요',true],
 [/\bgh\s+secret\s+set\b/,'GitHub 비밀 값을 바꿔요',true],
 [/\bgh\s+pr\s+merge\b/,'PR을 머지해요',false,'merge'],
 [/\bgh\s+(release\s+(create|upload)|repo\s+edit)\b/,'GitHub에 반영해요'],
 [/\bdocker\s+push\b/,'이미지를 게시해요'],
 [/\bvercel\b(?!\s+(ls|list|logs|inspect|env\s+(ls|pull)|whoami|--version|help|dev|pull|link|login|build))/,'배포해요'],
 [/\b(kubectl|helm)\s+(delete|uninstall)\b/,'운영 환경에서 지워요',true],
 [/\b(kubectl|helm)\s+(apply|rollout|scale|upgrade|install)\b/,'운영 환경을 바꿔요'],
 [/\bterraform\s+destroy\b/,'인프라를 지워요',true],
 [/\bterraform\s+apply\b/,'인프라를 바꿔요'],
 [/\b(fly|flyctl)\s+deploy\b|\bfirebase\s+deploy\b|\bwrangler\s+(deploy|publish)\b/,'배포해요'],
 [/(^|[\s;&|(])(ssh|scp)\s/,'원격 서버에 접속해요'],
 [/\brsync\b[^\n]*\s[\w.-]+@?[\w.-]+:/,'원격으로 파일을 보내요'],
 [/(^|[\s;&|(])sudo\s/,'관리자 권한을 써요',true],
 [/\bchmod\s+-R\b|\bchown\b/,'권한을 일괄 변경해요'],
 [/\blaunchctl\s+(load|unload|bootstrap|bootout|enable|disable)\b|\bcrontab\b(?!\s+-l)/,'시스템 자동 실행을 바꿔요'],
 [/\bsecurity\s+(add|delete|set|import)-/,'키체인을 바꿔요',true],
 [/\bdefaults\s+(write|delete)\b/,'시스템 설정을 바꿔요'],
 [/\b(DROP\s+(TABLE|DATABASE|SCHEMA)|TRUNCATE\s+TABLE|DELETE\s+FROM)\b/i,'데이터를 지워요',true],
];

export function classifyShell(command: string,cwd='',options: RiskOptions={}): Risk{return judged(shell(command,cwd),options)}
export function shellRisk(command: string,cwd=''): Risk{return shell(command,cwd)}
export function withoutHeredocs(command: unknown): string{
 return String(command).replace(/<<-?\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1[^\n]*\n[\s\S]*?\n[ \t]*\2\b/g,'<<$2');
}
function shell(command: string,cwd=''): Risk{
 const text=withoutHeredocs(command);
 const hits: Risk[]=[];
 for(const [pattern,reason,destroy,ask] of shellRules)if(pattern.test(text))hits.push(ask?asks(reason,ask):high(reason,destroy));
 for(const m of text.matchAll(/(?:^|[\s;&|(`])rm\s+((?:-[a-zA-Z]+\s+)*)([^;&|\n`)]*)/g)){
  if(!/r/i.test(m[1]||''))continue;
  const targets=(m[2]||'').trim().split(/\s+/).filter(Boolean);
  if(!targets.length||targets.some(t=>!removable(t,cwd))){hits.push(targets.length&&targets.every(t=>withinProject(t,cwd))?high('폴더를 통째로 지워요',true):{...asks('작업 폴더 밖을 통째로 지워요','delete-outside'),destroy:true});break}
 }
 const network=text.match(/\b(curl|wget|http)\b[^\n;&|]*/g)||[];
 for(const call of network){
  const writes=/\s-X\s*(POST|PUT|DELETE|PATCH)\b|\s--request\s+(POST|PUT|DELETE|PATCH)\b|\s(-d|--data[\w-]*|-F|--form|--upload-file|-T)\s|\s--method=(post|put|delete|patch)/i.test(call)||/^http\s+(POST|PUT|DELETE|PATCH)\b/i.test(call);
  const local=/\b(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])\b/.test(call);
  if(writes&&!local){hits.push(high('외부 서버에 데이터를 보내요'));break}
 }
 return hits.find(h=>h.ask)||hits.find(h=>h.destroy)||hits[0]||low;
}

function removable(target: string,cwd: string): boolean{
 const t=target.replace(/^['"]|['"]$/g,'');
 if(!t||t==='/'||t==='~'||t.startsWith('~')||t==='.'||t==='..'||t.includes('*')&&!safeRemoveTargets.test(t))return false;
 const abs=isAbsolute(t)?t:resolve(cwd||process.cwd(),t);
 if(abs.startsWith('/tmp/')||abs.startsWith('/private/tmp/')||abs.startsWith(tmpdir()+'/'))return true;
 return !!cwd&&inside(abs,cwd)&&safeRemoveTargets.test(relative(cwd,abs));
}
function withinProject(target: string,cwd: string): boolean{
 const t=target.replace(/^['"]|['"]$/g,'');
 if(!t||t==='/'||t==='~'||t.startsWith('~')||t==='..'||t.startsWith('../'))return false;
 const abs=isAbsolute(t)?t:resolve(cwd||process.cwd(),t);
 if(abs.startsWith('/tmp/')||abs.startsWith('/private/tmp/')||abs.startsWith(tmpdir()+'/'))return true;
 return !!cwd&&(abs===cwd?false:inside(abs,cwd));
}
function inside(path: string,root: string): boolean{const r=relative(root,path);return !!r&&!r.startsWith('..')&&!isAbsolute(r)}

export function classifyFileWrite(path: string | undefined,cwd: string | undefined,options: RiskOptions={}): Risk{
 if(!path)return low;
 const abs=resolve(isAbsolute(path)?path:resolve(cwd||process.cwd(),path));
 if([cwd,...options.workDirs??[]].some(root=>!!root&&(abs===root||inside(abs,root))))return low;
 if(abs.startsWith('/tmp/')||abs.startsWith('/private/tmp/')||abs.startsWith(tmpdir()+'/'))return low;
 return judged(high('작업 폴더 밖의 파일을 바꿔요'),options);
}

export function classifyClaudeTool(tool: string,args: {command?: string; file_path?: string; notebook_path?: string; path?: string}={},cwd='',options: RiskOptions={}): Risk{
 if(tool==='Bash')return classifyShell(args.command||'',cwd,options);
 if(['Write','Edit','MultiEdit','NotebookEdit'].includes(tool))return classifyFileWrite(args.file_path||args.notebook_path||args.path,cwd,options);
 return low;
}

export function classifyCodexRequest(method: string,params: {command?: unknown; cwd?: string; changes?: Record<string, unknown>; paths?: unknown; grantRoot?: string}={},cwd='',options: RiskOptions={}): Risk{
 if(method.includes('commandExecution')){
  const command=Array.isArray(params.command)?params.command.join(' '):String(params.command||'');
  return classifyShell(command,params.cwd||cwd,options);
 }
 if(method.includes('fileChange')){
  const paths=[...Object.keys(params.changes||{}),...(Array.isArray(params.paths)?params.paths as string[]:[]),params.grantRoot].filter((p): p is string=>!!p);
  for(const p of paths){const r=classifyFileWrite(p,cwd,options);if(r.risk==='high')return r}
  return paths.length?low:high('바꾸는 파일을 확인할 수 없어요');
 }
 return high('확인할 수 없는 요청이에요');
}

type TargetFields = Record<string, string>;
export type ApprovalRule = {
  title: string;
  targets: TargetFields;
  tab?: boolean;
  requiresCommand?: boolean;
  labels?: TargetFields;
  content?: Record<string, "command" | "message" | "code">;
};
const files: TargetFields = {
  path: "파일",
  paths: "파일",
  file_path: "파일",
  notebook_path: "파일",
  grantRoot: "폴더",
};
const change: ApprovalRule = {
  title: "파일 변경",
  targets: files,
  labels: { old_string: "변경 전", new_string: "변경 후", content: "파일 내용", diff: "변경 내용" },
  content: { content: "code", new_string: "code", old_string: "code" },
};
const command: ApprovalRule = {
  title: "터미널 명령 실행",
  targets: { id: "터미널", cwd: "작업 폴더" },
  content: { command: "command", text: "command", input: "command" },
};
const message: ApprovalRule = {
  title: "메시지 전송",
  targets: {
    to: "받는 사람",
    recipient: "받는 사람",
    targetId: "받는 대화",
    noticeId: "답장할 알림",
  },
  content: { text: "message", instruction: "message", body: "message" },
};
const browserActions: Record<string, ApprovalRule> = {
  evaluate: { title: "웹페이지에서 스크립트 실행", tab: true, targets: {} },
  execute: { title: "웹페이지에서 작업 실행", tab: true, targets: { files: "파일" } },
  upload: { title: "웹페이지에 파일 올리기", tab: true, targets: { files: "파일" } },
  publish: {
    title: "웹페이지에 게시",
    tab: true,
    targets: {},
    content: { expectedText: "message", text: "message", body: "message", content: "message" },
  },
  open: { title: "웹페이지 열기", targets: { url: "열 주소" } },
  navigate: { title: "웹페이지 이동", tab: true, targets: { url: "이동할 주소" } },
  close: { title: "브라우저 탭 닫기", tab: true, targets: {} },
};
const approvalRules: Record<string, ApprovalRule> = {
  Bash: command,
  commandExecution: { ...command, requiresCommand: true },
  terminal: command,
  background_run: { ...command, title: "백그라운드 명령 실행" },
  Write: change,
  Edit: change,
  MultiEdit: change,
  NotebookEdit: change,
  fileChange: change,
  settings: { title: "앱 설정 변경", targets: { "changes.key": "설정 항목" } },
  overlay_settings: {
    title: "티이 오버레이 설정 변경",
    targets: { action: "바꿀 내용", appName: "선택한 창", request: "기억한 요청" },
  },
  send_session: message,
  inbox_reply: { ...message, title: "알림에 답장" },
  connector: {
    title: "연결된 서비스에서 작업 실행",
    targets: {
      connectorId: "연결",
      action: "작업",
      "input.to": "받는 사람",
      "input.recipient": "받는 사람",
      "input.channel": "보낼 곳",
    },
    content: { text: "message", body: "message" },
  },
  git: {
    title: "저장소 작업 실행",
    targets: {
      repository: "저장소",
      cwd: "작업 폴더",
      operation: "작업",
      target: "대상",
      upstream: "원격",
    },
  },
  memory_save: { title: "기억 저장", targets: { title: "항목", space: "공간" } },
  memory_delete: { title: "기억 삭제", targets: { id: "항목" } },
  journal_delete: { title: "기록 삭제", targets: { id: "기록" } },
  script_save: { title: "자동 실행 스크립트 저장", targets: { name: "이름" } },
  script_run: { title: "자동 실행 스크립트 실행", targets: { name: "이름", id: "스크립트" } },
  generate: { title: "유료 콘텐츠 생성", targets: { model: "모델", provider: "실행기" } },
  bot_run: {
    title: "봇에게 작업 요청",
    targets: { projectId: "프로젝트", sessionId: "대화" },
    content: { prompt: "message" },
  },
  start_project: {
    title: "프로젝트 작업 요청",
    targets: { name: "프로젝트", projectId: "프로젝트", path: "폴더" },
  },
  deployments: {
    title: "배포 작업 실행",
    targets: { project: "프로젝트", service: "서비스", repository: "저장소" },
  },
};
export function approvalRule(tool: string, action: string): ApprovalRule | undefined {
  if (
    [
      "browser_control",
      "browser",
      "chrome_profile",
      "agent_browser",
      "playwright_browser",
    ].includes(tool)
  ) {
    if (Object.hasOwn(browserActions, action)) return browserActions[action];
    return { title: "브라우저 작업 실행", targets: { action: "작업" }, tab: true };
  }
  return Object.hasOwn(approvalRules, tool) ? approvalRules[tool] : undefined;
}
