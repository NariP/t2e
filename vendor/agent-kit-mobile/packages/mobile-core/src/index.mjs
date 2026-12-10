import {observeTargets,prepareTarget,executeRecipe} from './interaction.mjs';
import {randomUUID} from 'node:crypto';

export class MobileError extends Error { constructor(code,message){super(message);this.code=code;} }
const deny=(code,message)=>{throw new MobileError(code,message);};
const reads=new Set(['status','frame','observe','find','apps','appearance']);
export class MobileController {
  // idleMs: a device nobody has read or touched for this long is disconnected (like closing a finished browser tab).
  constructor({drivers,clock=()=>Date.now(),leaseMs=10000,idleMs=10*60000}) {
    this.drivers=drivers;this.clock=clock;this.leaseMs=leaseMs;this.idleMs=idleMs;this.sessions=new Map();this.bindings=new Map();
    this.monitor=null;
  }
  start(){if(!this.monitor)this.monitor=setInterval(()=>this.sweep(),1000).unref();}
  sweep(){
    for(const s of [...this.sessions.values()]){
      if(s.owner&&s.expiresAt<this.clock())this.release(s).catch(()=>{});
      else if(!s.owner&&s.state==='connected'&&this.clock()-s.lastSeen>this.idleMs){s.state='closing';this.disconnect(s.scope,s.id).catch(()=>{});}
    }
  }
  async list(){return (await Promise.all(Object.entries(this.drivers).map(async([platform,d])=>{try{return (await d.list()).map(v=>({...v,platform}));}catch(e){return [{platform,unavailable:true,message:e.message}];}}))).flat();}
  async connect(scope,deviceId,platform){
    if(!scope||typeof scope!=='string'||scope.length>256)deny('invalid_scope','대화 연결을 확인해 주세요.');
    const key=platform+':'+deviceId,existing=this.bindings.get(key);
    if(existing){const s=this.sessions.get(existing);if(s.scope!==scope)deny('control_conflict','다른 대화가 사용하는 기기예요.');return this.info(s);}
    const driver=this.drivers[platform];if(!driver)deny('unsupported','지원하지 않는 기기예요.');
    const devices=await driver.list();if(!devices.some(v=>v.id===deviceId))deny('device_unavailable','기기를 다시 선택해 주세요.');
    if(this.bindings.has(key))return this.connect(scope,deviceId,platform);
    // Reserve before asynchronous boot to prevent simultaneous conversations from attaching.
    const s={id:randomUUID(),scope,deviceId,platform,driver,epoch:1,owner:null,expiresAt:0,state:'starting',tail:Promise.resolve(),requests:new Map(),lastSeen:this.clock()};
    this.sessions.set(s.id,s);this.bindings.set(key,s.id);
    try{s.ready=driver.connect(deviceId);s.device=await s.ready;s.state='connected';return this.info(s);}catch(e){this.sessions.delete(s.id);this.bindings.delete(key);throw e;}
  }
  get(scope,id){const s=this.sessions.get(id);if(!s||s.scope!==scope)deny('not_found','이 대화에 연결된 기기가 아니에요.');return s;}
  info(s){return {id:s.id,platform:s.platform,deviceId:s.deviceId,state:s.state,epoch:s.epoch,owner:s.owner,expiresAt:s.expiresAt,capabilities:s.device?.capabilities||{},geometry:s.device?.geometry||null};}
  status(scope){return [...this.sessions.values()].filter(s=>s.scope===scope).map(s=>this.info(s));}
  async release(s){s.epoch++;s.visualFrames?.clear();s.owner=null;s.expiresAt=0;await s.tail.catch(()=>{});await s.device?.cancel();}
  async claim(scope,id,owner,expectedEpoch){
    const s=this.get(scope,id);if(!['human','agent'].includes(owner))deny('invalid_owner','제어권 오류');
    if(s.epoch!==expectedEpoch)deny('control_conflict','제어권이 바뀌었어요. 상태를 다시 확인하세요.');
    // Invalidate immediately; queued and in-flight gesture checkpoints see the new epoch.
    const nextEpoch=s.epoch+1;await this.release(s);if(s.epoch!==nextEpoch)deny('control_conflict','제어권이 다시 바뀌었어요.');s.owner=owner;s.expiresAt=this.clock()+this.leaseMs;return this.info(s);
  }
  heartbeat(scope,id,actor,epoch){const s=this.get(scope,id);this.authorize(s,actor,epoch);s.expiresAt=this.clock()+this.leaseMs;return this.info(s);}
  authorize(s,actor,epoch){if(s.owner!==actor||s.epoch!==epoch||s.expiresAt<this.clock())deny('control_conflict','입력 권한이 없거나 만료됐어요. 제어권을 확인해 주세요.');}
  async request(scope,id,actor,input){
    input=structuredClone(input);
    const s=this.get(scope,id);s.lastSeen=this.clock();if(s.state!=='connected')deny('device_starting','기기를 준비하고 있어요.');
    if(input.action==='status')return this.info(s);
    if(reads.has(input.action)){
      if(input.action==='appearance')return s.device.appearance?await s.device.appearance():null;
      if(input.action==='frame'){const frame=await s.device.frame();s.visualFrames??=new Map();s.visualFrames.set(actor,{id:frame.frameId,epoch:s.epoch,revision:s.device.geometry?.revision,at:this.clock()});return frame;}
      if(['observe','find'].includes(input.action)){const run=()=>observeTargets(s,input,this.clock);const result=s.tail.then(run,run);s.tail=result.catch(()=>{});return result;}
      return s.device.apps();
    }
    this.authorize(s,actor,input.epoch);
    if(typeof input.requestId!=='string'||input.requestId.length>100)deny('request_id_required','입력 요청 ID가 필요해요.');
    const fingerprint=JSON.stringify({...input,epoch:undefined});
    const old=s.requests.get(input.requestId);
    if(old){if(old.fingerprint!==fingerprint)deny('conflict','같은 요청 ID의 내용이 달라요.');return old.promise;}
    if(s.requests.size>=4096)deny('request_limit','기기의 요청 보관 한도에 도달했어요. 입력을 종료하고 다시 연결하세요.');
    const entry={fingerprint};
    const run=async()=>{
      this.authorize(s,actor,input.epoch);
      if(s.pendingOperation)deny('operation_settling','이전 입력 결과를 확인 중이에요. 상태를 읽은 뒤 다시 확인해 주세요.');
      const geometry=s.device.geometry;
      if(input.geometryRevision!==undefined&&input.geometryRevision!==geometry?.revision)deny('stale_geometry','화면 방향이 바뀌었어요. 새 화면을 읽어 주세요.');
      const guard=()=>{this.authorize(s,actor,input.epoch);s.expiresAt=this.clock()+this.leaseMs;};
      guard();
      let sent=false;
      try{
        if(input.action==='execute')return await executeRecipe(s,input,{guard,clock:this.clock,actor});
        let action=input;
        if(input.targetRef)action={...input,...await prepareTarget(s,{...input,op:input.action},this.clock)};
        guard();sent=true;s.visualFrames?.clear();const result=await s.device.act(action,guard);return {delivery:'completed',task:'pending',...result};
      }
      catch(e){await s.device.cancel().catch(()=>{});return {delivery:sent?(e.code==='control_conflict'?'partial':'unknown'):'not_started',error:{code:e.code||'input_failed',message:e.message},retry:sent?'reconcile_first':'inspect_then_resume'};}
    };
    entry.promise=s.tail.then(run,run);s.requests.set(input.requestId,entry);s.tail=entry.promise.catch(()=>{});return entry.promise;
  }
  async disconnect(scope,id){const s=this.get(scope,id);await s.ready?.catch(()=>{});await this.release(s);await s.device?.close();this.sessions.delete(id);this.bindings.delete(s.platform+':'+s.deviceId);}
  async dispose(){clearInterval(this.monitor);for(const s of [...this.sessions.values()])await this.disconnect(s.scope,s.id).catch(()=>{});}
}
