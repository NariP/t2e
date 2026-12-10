import {createReadStream} from 'node:fs';
import {readdir,access} from 'node:fs/promises';
import {createInterface} from 'node:readline';
import {join} from 'node:path';
import {homedir} from 'node:os';

import type {HistoryMessage} from './types.ts';

interface Lineage { sessionId: string; tip?: string; anchors?: string[] }
interface Recovered { messages: HistoryMessage[]; historyTruncated: boolean }
interface Row {
  uuid?: string; sessionId?: string; isSidechain?: boolean; type?: string; subtype?: string;
  parentUuid?: string; logicalParentUuid?: string; isCompactSummary?: boolean;
  message?: {id?: string; content?: string | Array<{type: string; text?: string}>};
}

export async function claudeStartFolder(sessionId: string, root=process.env.CLAUDE_CONFIG_DIR||join(homedir(),'.claude')): Promise<string | null>{
 const projects=join(root,'projects');
 try{
  for(const dir of await readdir(projects,{withFileTypes:true})){
   if(!dir.isDirectory())continue;
   try{await access(join(projects,dir.name,`${sessionId}.jsonl`));return dir.name}catch{}
  }
 }catch{}
 return null;
}
export async function recoverClaudeHistory({sessionId,cwd,tip,anchors,root=process.env.CLAUDE_CONFIG_DIR||join(homedir(),'.claude')}: Lineage & {cwd: string; root?: string}): Promise<Recovered | null>{
 const projects=join(root,'projects');
 const expected=join(projects,cwd.replace(/[^a-zA-Z0-9]/g,'-'),`${sessionId}.jsonl`);
 const files=[expected];
 for(const dir of await readdir(projects,{withFileTypes:true})){
  if(dir.isDirectory()){const path=join(projects,dir.name,`${sessionId}.jsonl`);if(path!==expected)files.push(path);}
 }
 for(const file of files){
  try{return await readClaudeLineage(file,{sessionId,tip,anchors});}
  catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}
 }
 return null;
}
export async function readClaudeLineage(file: string,{sessionId,tip,anchors}: Lineage): Promise<Recovered | null>{
 if(!tip||!anchors?.length)return null;
 const known=new Set(anchors),nodes=new Map<string, {parent?: string; message: HistoryMessage | null}>();
 const input=createReadStream(file,{encoding:'utf8'}),lines=createInterface({input,crlfDelay:Infinity});
 try{
  for await(const line of lines){
   let row: Row;try{row=JSON.parse(line)}catch{continue}
   if(!row.uuid||row.sessionId!==sessionId||row.isSidechain)continue;
   const boundary=row.type==='system'&&row.subtype==='compact_boundary';
   const content=row.message?.content;
   const text=typeof content==='string'?content:Array.isArray(content)?content.filter(c=>c.type==='text').map(c=>c.text||'').join('\n'):'';
   const role=row.type==='user'||row.type==='assistant'?row.type:null;
   const visible=role&&!row.isCompactSummary&&text.trim();
   nodes.set(row.uuid,{parent:boundary?row.logicalParentUuid:row.parentUuid,
    message:role&&visible?{id:role==='assistant'?(row.message?.id||row.uuid):row.uuid,role,text,attachments:[]}:null});
   if(row.uuid===tip)break;
  }
 }finally{lines.close();input.destroy();}
 const chain: HistoryMessage[]=[],visited=new Set<string>();let cursor: string | undefined=tip,found=false;
 while(cursor){
  if(visited.has(cursor))return null;
  visited.add(cursor);const node=nodes.get(cursor);if(!node)return null;
  if(node.message){
   const message={...node.message};
   if(known.has(cursor))message.id=cursor;
   chain.push(message);
   if(known.has(message.id)){found=true;break;}
  }
  cursor=node.parent;
 }
 if(!found)return null;
 const messages: HistoryMessage[]=[];
 for(const message of chain.reverse()){
  const prior=messages.at(-1);
  if(prior?.id===message.id){if(prior.text!==message.text)prior.text+='\n'+message.text;}
  else messages.push(message);
 }
 return {messages:messages.slice(0,2001),historyTruncated:messages.length>2001};
}
