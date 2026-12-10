import {randomUUID} from 'node:crypto';
import {rankTargets,invokeBeforeDeadline} from '../../interaction-core/src/index.mjs';
const fail=(code,message)=>{throw Object.assign(new Error(message),{code});};
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const identity=n=>JSON.stringify([n.id,n.label,n.role,n.context]);
const trimNode=n=>({ref:n.ref,label:String(n.label||'').slice(0,300),role:n.role,score:n.score,bounds:n.bounds});
const goals=new Set(['query','role','limit','maxNodes','within']);
export function searchGoal(input){return Object.fromEntries(Object.entries(input).filter(([k])=>goals.has(k)));}
export async function observeTargets(s,input,clock){
 const raw=await s.device.observe(input),goal=searchGoal(input);
 if(goal.within!==undefined&&(typeof goal.within!=='string'||goal.within.length>300))fail('invalid_search','검색 범위를 확인해 주세요.');
 if(!Array.isArray(raw.nodes))return {...raw,tree:undefined,task:'pending',nextActions:['capture_screen','inspect_visible_target'],imageRequired:true};
 const nodes=goal.within?raw.nodes.filter(n=>String(n.context||'').includes(goal.within)):raw.nodes;
 const ranked=rankTargets(nodes,goal),observationId=randomUUID();
 const previous=s.lastObservation;
 const changed=ranked.candidates.filter(n=>previous?.get(n.id)!==identity(n));
 s.lastObservation=new Map(ranked.candidates.map(n=>[n.id,identity(n)]));
 const refs=new Map();const candidates=ranked.candidates.map((n,i)=>{const ref='target-'+i;refs.set(ref,n);return trimNode({...n,ref});});
 s.observations??=new Map();s.observations.set(observationId,{refs,epoch:s.epoch,geometryRevision:s.device.geometry?.revision,at:clock()});
 while(s.observations.size>16)s.observations.delete(s.observations.keys().next().value);
 const truncated=!!raw.truncated||ranked.truncated;
 const selected=goal.query&&ranked.exactCount===1&&!truncated?candidates.find(n=>n.score===1000)?.ref:null;
 return {observationId,coverage:goal.within?'scoped_visible_screen':'visible_screen',geometry:s.device.geometry,capabilities:s.device.capabilities,
  candidates,selected:selected??null,exactCount:ranked.exactCount,examined:ranked.examined,truncated,changedCount:changed.length,
  nextActions:selected?[]:ranked.exactCount>1?['narrow_scope']:candidates.length?['inspect_candidates']:['use_app_search','scroll_visible_region','capture_screen']};
}
export async function prepareTarget(s,step,clock){
 const saved=s.observations?.get(step.observationId),node=saved?.refs.get(step.targetRef);
 if(!node||saved.epoch!==s.epoch||saved.geometryRevision!==s.device.geometry?.revision||clock()-saved.at>120000)fail('target_expired','대상을 다시 찾아 주세요.');
 // Validate only target identity, not an unrelated whole-screen revision.
 const raw=await s.device.observe({});
 if(raw.truncated)fail('incomplete_observation','전체 대상 범위를 확인하지 못했어요. 화면에서 다시 확인해 주세요.');
 const matches=raw.nodes?.filter(n=>identity(n)===identity(node)&&!n.hidden&&!n.disabled&&!n.sensitive)??[];
 if(matches.length!==1)fail('target_changed','대상이 바뀌었거나 여러 개예요. 범위를 좁혀 다시 찾아 주세요.');
 const target=matches[0],b=target.bounds;
 if(!b||![b.x,b.y,b.width,b.height].every(Number.isFinite)||b.width<=0||b.height<=0||b.x<0||b.y<0||b.x+b.width>1||b.y+b.height>1)fail('target_offscreen','화면 안의 대상을 확인해 주세요.');
 return {action:step.op==='click'?'tap':step.op,x:b.x+b.width/2,y:b.y+b.height/2,geometryRevision:s.device.geometry?.revision};
}
export function validateRecipe(input){
 if(!Array.isArray(input.steps)||input.steps.length<1||input.steps.length>20)fail('invalid_recipe','절차는 1~20단계로 지정해 주세요.');
 const allowed=new Set(['find','observe','wait_for','tap','click','text','key','swipe','home','back','launch']);
 for(const step of input.steps){
  if(!step||!allowed.has(step.op))fail('invalid_recipe','지원하지 않는 절차 동작이에요.');
  if(step.op==='wait_for'&&(!step.goal?.query||!Number.isInteger(step.timeoutMs??3000)||(step.timeoutMs??3000)<1||(step.timeoutMs??3000)>10000))fail('invalid_recipe','대기할 대상과 10초 이하 제한을 지정해 주세요.');
  if(step.goal)rankTargets([],searchGoal(step.goal));
  if(['click','tap'].includes(step.op)&&!step.targetRef&&!step.target&&step.frameId===undefined)fail('target_required','묶음 클릭에는 관찰한 대상이 필요해요.');
 }
}
export async function executeRecipe(s,input,{guard,clock,actor}){
 validateRecipe(input);
 const started=clock(),completedSteps=[];let observation,dispatched=false,aborted=false;
 const bounded=fn=>invokeBeforeDeadline({deadlineAt:started+30000,now:clock},signal=>{
  signal.addEventListener('abort',()=>{aborted=true;},{once:true});
  const pending=Promise.resolve().then(fn);s.pendingOperation=pending;
  pending.then(()=>{if(s.pendingOperation===pending)s.pendingOperation=null},()=>{if(s.pendingOperation===pending)s.pendingOperation=null});return pending;
 });
 const check=()=>{guard();if(aborted||clock()-started>=30000)fail('deadline','절차 실행 시간을 초과했어요.');};
 try{
  for(let index=0;index<input.steps.length;index++){
   const step=input.steps[index];check();
   if(['observe','find','wait_for'].includes(step.op)){
    const deadline=clock()+(step.op==='wait_for'?(step.timeoutMs??3000):0);
    do{observation=await bounded(()=>observeTargets(s,step.goal??{},clock));check();if(step.op!=='wait_for'||observation.selected||observation.imageRequired||observation.exactCount>1)break;await sleep(Math.min(250,Math.max(0,deadline-clock())));}while(clock()<deadline);
    if(step.op==='wait_for'&&!observation.selected)fail('target_not_found','대상을 확인하지 못했어요. 다음 탐색 방법을 사용해 주세요.');
   }else{
    let action={...step,action:step.op};
    if(step.target){observation=await bounded(()=>observeTargets(s,step.target,clock));check();if(!observation.selected)fail('target_not_found','대상을 하나로 확인하지 못했어요.');action={...action,...await bounded(()=>prepareTarget(s,{op:step.op,observationId:observation.observationId,targetRef:observation.selected},clock))};}
    else if(step.targetRef)action={...action,...await bounded(()=>prepareTarget(s,{...step,observationId:step.observationId??observation?.observationId,targetRef:step.targetRef==='selected'?observation?.selected:step.targetRef},clock))};
    if(step.frameId!==undefined){
     const frame=s.visualFrames?.get(actor);
     if(!frame||frame.id!==step.frameId||frame.epoch!==s.epoch||frame.revision!==s.device.geometry?.revision||clock()-frame.at>15000)fail('frame_expired','새 화면을 읽고 좌표를 다시 확인해 주세요.');
     if(![step.x,step.y].every(v=>Number.isFinite(v)&&v>=0&&v<=1))fail('invalid_point','화면 안의 좌표를 지정해 주세요.');
     action.action=step.op==='click'?'tap':step.op;
    }
    check();dispatched=true;s.visualFrames?.clear();await bounded(()=>s.device.act(action,check));dispatched=false;
   }
   completedSteps.push(String(index));
  }
  return {delivery:'completed',task:'pending',completedSteps,observation};
 }catch(e){return {delivery:dispatched?'unknown':completedSteps.length?'partial':'not_started',task:'blocked',completedSteps,resumeFromStep:completedSteps.length,observation,error:{code:e.code||'input_failed',message:e.message},retry:dispatched?'reconcile_first':'inspect_then_resume'};}
}
