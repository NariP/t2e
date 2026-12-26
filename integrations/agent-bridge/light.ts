import {PROVIDERS,isProvider,runners} from './runners.ts';
import type {Provider} from './runners.ts';
import {isUsageLimit} from './limit-detect.ts';
import {askCodexOnce, oneShotParams} from './codex-oneshot.ts';
import type {Query} from './session-inquiry.ts';
import type {RunConfig} from './types.ts';

type Tier = 'low' | 'medium';
interface LightConfig extends RunConfig {
  tier: Tier;
  instructions: string;
  json?: boolean;
  timeoutMs?: number;
  tierModels?: {claude?: {model?: string}; codex?: {model?: string; effort?: string}};
}
function failure(engine: string, detail: unknown): Error & {code?: string} {
  const limited = isUsageLimit(detail);
  const error: Error & {code?: string} = Error(limited ? `${engine} usage limit reached.` : `${engine} did not answer.`);
  if (limited) error.code = 'usage_limit';
  return error;
}

const claudeModels: Record<Tier, string>={low:'haiku',medium:'sonnet'};
const codexEffort: Record<Tier, string>={low:'low',medium:'medium'};

function parse(answer: string,wantJson: boolean): unknown{
 if(!wantJson)return answer.trim();
 const text=answer.trim().replace(/^```(?:json)?\s*/i,'').replace(/```\s*$/,'');
 try{return JSON.parse(text)}catch{}
 const start=text.indexOf('{'),end=text.lastIndexOf('}');
 if(start>=0&&end>start)try{return JSON.parse(text.slice(start,end+1))}catch{}
 throw Error('The light model reply was not in the expected format.');
}

async function viaClaude(config: LightConfig,env: NodeJS.ProcessEnv,query: Query): Promise<string>{
 const controller=new AbortController();const timer=setTimeout(()=>controller.abort(),config.timeoutMs||90000);
 try{
  let answer='';let done=false;
  const options={cwd:config.cwd,pathToClaudeCodeExecutable:config.claudePath,env,abortController:controller,
   settingSources:[],tools:[],mcpServers:{},strictMcpConfig:true,persistSession:false,permissionMode:'default',maxTurns:1,
   model:(config.tier==='low'&&config.tierModels?.claude?.model)||claudeModels[config.tier]||'haiku',extraArgs:{'no-chrome':null},
   canUseTool:async()=>({behavior:'deny',message:'Answer without tools.'}),
   systemPrompt:config.instructions+(config.json?'\nRespond with a single JSON object only, no prose, no code fence.':'')};
  for await(const event of query({prompt:JSON.stringify(config.packet??{}),options})){
   if(event.type==='assistant')answer=(event.message?.content||[]).filter(c=>c.type==='text').map(c=>c.text).join('\n');
   if(event.type==='result'){
    if(event.is_error||event.subtype!=='success')throw failure('Claude',event.result);
    answer=event.result||answer;done=true;
   }
  }
  if(!done||!answer.trim())throw Error('Claude returned an empty reply.');
  return answer;
 }finally{clearTimeout(timer)}
}

async function viaCodex(config: LightConfig,env: NodeJS.ProcessEnv): Promise<string>{
 if(!config.codexPath)throw Error('The Codex runner was not found.');
 const params=oneShotParams(config.cwd,config.instructions+(config.json?'\nRespond with a single JSON object only, no prose, no code fence.':''));
 params.config.model_reasoning_effort=(config.tier==='low'&&config.tierModels?.codex?.effort)||codexEffort[config.tier]||'low';
 if(config.tier==='low'&&config.tierModels?.codex?.model)params.model=config.tierModels.codex.model;
 return askCodexOnce({
  codexPath:config.codexPath,cwd:config.cwd,env,client:'t2e_light',params,
  input:JSON.stringify(config.packet??{}),
  timeoutMs:config.timeoutMs||90000,
  onToolRequest:'refuse',
  errors:{start:'Could not start Codex.',exit:'Codex exited.',timeout:'Codex timed out.',
   request:detail=>Error(detail||'The Codex request failed.'),
   incomplete:detail=>failure('Codex',detail)},
 });
}

type OneShot='claude'|'codex';
const via: Record<OneShot,{run(config: LightConfig,env: NodeJS.ProcessEnv,query: Query): Promise<string>; ready(config: LightConfig): boolean}>={
 claude:{run:viaClaude,ready:config=>!!config.claudePath},
 codex:{run:(config,env)=>viaCodex(config,env),ready:()=>true},
};
export async function answerLight(config: LightConfig,env: NodeJS.ProcessEnv,query: Query){
 const first: Provider=isProvider(config.provider)&&runners[config.provider].oneShot?config.provider:'claude';
 const order=[first,...PROVIDERS.filter(p=>p!==first&&runners[p].oneShot)].filter((p): p is OneShot=>p in via);
 let lastError: unknown;
 for(const [index,provider] of order.entries()){
  try{
   const answer=await via[provider].run(config,env,query);
   return {value:parse(answer,!!config.json),provider,switched:index>0};
  }catch(error){
   lastError=error;
   if((error as {code?: string}).code!=='usage_limit'&&via[provider].ready(config))break;
  }
 }
 throw lastError||Error('The light model call failed.');
}
