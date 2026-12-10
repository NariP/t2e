// Pure, serializable target ranking shared by DOM and native accessibility adapters.
export function createTargetSearch(){
 const normalize=value=>String(value??'').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim();
 const score=(label,query)=>{const value=normalize(label),q=normalize(query);return !q?1:value===q?1000:(value.includes(q)?100:0)+q.split(' ').filter(t=>value.includes(t)).length*10;};
 return {normalize,score};
}
export function rankTargets(nodes,{query='',role,limit=20,maxNodes=12000}={}){
 if(typeof query!=='string'||query.length>300||!Number.isInteger(limit)||limit<1||limit>50||!Number.isInteger(maxNodes)||maxNodes<1||maxNodes>12000)throw Error('invalid_search');
 const search=createTargetSearch(),ranked=[];let examined=0,exactCount=0;
 for(const node of nodes){if(examined>=maxNodes)break;examined++;
  if(node.hidden||node.disabled||node.sensitive||role&&node.role!==role)continue;
  const score=search.score(node.label,query);if(score===1000)exactCount++;
  if(score>0){ranked.push({...node,score});ranked.sort((a,b)=>b.score-a.score);if(ranked.length>limit)ranked.pop();}
 }
 return {candidates:ranked,examined,exactCount,truncated:examined<nodes.length};
}

// Bounds caller latency; adapters must honor signal, and hosts must retain ownership
// of any uncancellable operation until it settles before accepting another write.
export async function invokeBeforeDeadline({deadlineAt,signal,now=Date.now,makeError=(code,message)=>Object.assign(new Error(message),{code})},fn){
 const controller=new AbortController();let timer,onAbort;
 const stopped=new Promise((_,reject)=>{
  onAbort=()=>{controller.abort();reject(makeError('cancelled','Request was cancelled'));};
  signal?.addEventListener('abort',onAbort,{once:true});
  timer=setTimeout(()=>{controller.abort();reject(makeError('timeout','Adapter exceeded deadline'));},Math.min(2147483647,Math.max(0,deadlineAt-now())));
 });
 try{
  if(signal?.aborted||deadlineAt<=now())throw makeError(signal?.aborted?'cancelled':'timeout','Request stopped');
  return await Promise.race([Promise.resolve().then(()=>fn(controller.signal)),stopped]);
 }finally{clearTimeout(timer);signal?.removeEventListener('abort',onAbort);}
}
