import {mkdirSync,existsSync,symlinkSync,readFileSync,writeFileSync,renameSync,lstatSync,realpathSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {homedir} from 'node:os';
import {randomUUID} from 'node:crypto';

const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
import type {RunConfig} from './types.ts';
import {text as t} from './language.ts';

interface ThreadRecord { id: string; sourceId: string | null; tools?: string; toolNotice?: string }
export type CodexStorage = ReturnType<typeof codexStorage>;

export function codexStorage(config: RunConfig={},env: NodeJS.ProcessEnv=process.env){
 const defaultSource=resolve(join(homedir(),'.codex'));
 const home=resolve(config.codexStorageRoot||config.runnerProfileDir||join(homedir(),'Library/Application Support/app.t2e.desktop/codex'));
 if(home===defaultSource)throw new Error(t("T2E's Codex storage is the same as the default storage.", '티투이의 Codex 저장 공간이 기본 저장 공간과 같아요.'));
 mkdirSync(home,{recursive:true,mode:0o700});
 if(lstatSync(home).isSymbolicLink()||(existsSync(defaultSource)&&realpathSync(home)===realpathSync(defaultSource)))throw new Error(t("T2E's Codex storage must be a separate folder.", '티투이의 Codex 저장 공간은 독립된 폴더여야 해요.'));
 for(const name of ['AGENTS.md','AGENTS.override.md','skills','rules','plugins']){
  const target=join(home,name),original=join(defaultSource,name);
  if(existsSync(original)&&!existsSync(target)){
   try{symlinkSync(original,target)}catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e;}
  }
 }
 const records=join(home,'t2e-threads');mkdirSync(records,{recursive:true,mode:0o700});
 function file(id: string){if(!uuid.test(id))throw new Error(t('The Codex chat ID is not valid.', 'Codex 대화 ID가 올바르지 않아요.'));return join(records,id+'.json');}
 function lookup(id: string): ThreadRecord | null{const path=file(id);return existsSync(path)?JSON.parse(readFileSync(path,'utf8')):null;}
 function write(value: ThreadRecord){
  for(const key of new Set([value.id,value.sourceId].filter((k): k is string=>!!k))){const path=file(key),tmp=path+'.'+randomUUID()+'.tmp';writeFileSync(tmp,JSON.stringify(value),{mode:0o600});renameSync(tmp,path);}
 }
 function remember(id: string,sourceId: string | null=null){write({id,sourceId});}
 function update(key: string,patch: Partial<Pick<ThreadRecord,'tools'|'toolNotice'>>){const record=lookup(key);if(record)write({...record,...patch});}
 return {home,source:defaultSource,env:{...env,CODEX_HOME:home},lookup,remember,update};
}

export async function openPrivateThread({storage,request,resume,params}: {storage: CodexStorage; request: (method: string, params: Record<string, unknown>) => Promise<{thread: {id: string}; model?: string; reasoningEffort?: string}>; resume?: string | null; params: Record<string, unknown>}){
 if(!resume){const result=await request('thread/start',params);storage.remember(result.thread.id);return result;}
 const existing=storage.lookup(resume);
 if(!existing)throw new Error(t("This chat hasn't moved to T2E's own storage yet. Its existing history was kept.", '이 대화는 아직 티투이 전용 저장 공간으로 전환되지 않았어요. 기존 기록은 유지했어요.'));
 return request('thread/resume',{...params,threadId:existing.id,excludeTurns:true});
}
