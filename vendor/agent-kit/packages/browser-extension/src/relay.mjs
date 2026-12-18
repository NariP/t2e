// Profile-local CDP adapter. No remote-debugging port, profile guessing or page activation.
// The host authenticates the caller; owner-scoped tabs enforce session isolation.
export class ExtensionRelay {
 constructor({api,tabs}) {
  this.api=api;this.tabs=tabs;this.clients=new Map();this.targetIds=new Map();this.attached=new Set();this.attaching=new Map();this.revoked=new Set();
  api.debugger.onEvent.addListener((source,method,params)=>this.event(source,method,params));
  api.debugger.onDetach.addListener((source,reason)=>{
   this.attached.delete(source.tabId);if(reason==='canceled_by_user')this.revoked.add(source.tabId);
   for(const c of this.clients.values())for(const [id,s]of [...c.sessions])if(s.tab===source.tabId){c.sessions.delete(id);this.emit(c,{method:'Target.detachedFromTarget',params:{sessionId:id,targetId:this.targetIds.get(source.tabId)}})}
  });
 }
 client(sid){if(!this.clients.has(sid))this.clients.set(sid,{sid,sessions:new Map(),events:[],wake:null,auto:false});return this.clients.get(sid)}
 emit(c,event){if(c.events.length>=4096){c.events=[{method:'Inspector.detached',params:{reason:'Event buffer exceeded; reconnect and inspect'}}];c.overflow=true}else c.events.push(event);c.wake?.();}
 async poll(sid){const c=this.client(sid);if(!c.events.length)await new Promise(resolve=>{const timer=setTimeout(resolve,20000);c.wake=()=>{clearTimeout(timer);resolve()}});c.wake=null;return c.events.splice(0)}
 info(tab){return {targetId:this.targetIds.get(tab.id),type:'page',title:tab.title||'',url:tab.url,attached:this.attached.has(tab.id),canAccessOpener:false,browserContextId:'default'}}
 async resolve(id){const targets=await this.api.debugger.getTargets();for(const t of targets)if(t.tabId)this.targetIds.set(t.tabId,t.id);const t=targets.find(t=>t.id===id&&t.tabId);if(!t)throw Error('Target no longer exists');return t.tabId}
 async targets(sid){for(const t of await this.api.debugger.getTargets())if(t.tabId)this.targetIds.set(t.tabId,t.id);return (await this.tabs.list()).filter(t=>!this.tabs.leases[t.id]||this.tabs.leases[t.id].sid===sid).map(t=>this.info(t))}
 async attach(c,id,automatic=false){
  const tab=await this.tabs.get(await this.resolve(id),c.sid);if(this.revoked.has(tab.id))throw Error('Control cancelled by user; resume in extension');
  if(!this.attached.has(tab.id)){
   if(!this.attaching.has(tab.id))this.attaching.set(tab.id,this.api.debugger.attach({tabId:tab.id},'1.3').then(()=>this.attached.add(tab.id)).finally(()=>this.attaching.delete(tab.id)));
   await this.attaching.get(tab.id);
  }
  if(automatic){const old=[...c.sessions].find(([,s])=>s.tab===tab.id&&s.auto);if(old)return old[0]}
  const sessionId=crypto.randomUUID();c.sessions.set(sessionId,{tab:tab.id,auto:automatic});
  if(automatic)this.emit(c,{method:'Target.attachedToTarget',params:{sessionId,targetInfo:this.info(tab),waitingForDebugger:false}});return sessionId;
 }
 event(source,method,params){
  for(const c of this.clients.values())for(const [id,s]of [...c.sessions]){
   if(s.tab!==source.tabId||s.child!==source.sessionId)continue;
   let data=params;
   if(method==='Target.attachedToTarget'){
    const child=id+':'+params.sessionId;c.sessions.set(child,{tab:s.tab,child:params.sessionId,parent:id});data={...params,sessionId:child};
   }else if(method==='Target.detachedFromTarget'){
    const child=id+':'+params.sessionId;c.sessions.delete(child);data={...params,sessionId:child};
   }
   this.emit(c,{sessionId:id,method,params:data});
  }
 }
 async command(sid,{method,params={},sessionId}){
  const c=this.client(sid);if(c.overflow)throw Error('Relay event overflow; reconnect before continuing');
  const session=sessionId?c.sessions.get(sessionId):null;if(sessionId&&!session)throw Error('Unknown CDP session');
  // Browser-level sessions are aliases; never expose another Chrome profile.
  if(!session||session.browser){
   if(method==='Browser.getVersion')return {protocolVersion:'1.3',product:'Chrome/'+(globalThis.navigator?.userAgent.match(/(?:Headless)?Chrome\/([\d.]+)/)?.[1]||'125.0.0.0'),revision:'extension',userAgent:globalThis.navigator?.userAgent||'Chrome',jsVersion:'V8'};
   if(method==='Browser.getWindowForTarget'){const tab=await this.tabs.get(await this.resolve(params.targetId),sid,false);return {windowId:tab.windowId,bounds:{windowState:'normal'}}}
   if(method==='Target.getBrowserContexts')return {browserContextIds:['default']};
   if(method==='Target.getTargets')return {targetInfos:await this.targets(sid)};
   if(method==='Target.getTargetInfo'&&!params.targetId)return {targetInfo:{targetId:'profile',type:'browser',title:'',url:'',attached:true}};
   if(method==='Target.getTargetInfo'){const tab=await this.tabs.get(await this.resolve(params.targetId),sid,false);return {targetInfo:this.info(tab)}}
   if(method==='Runtime.runIfWaitingForDebugger')return {};
   if(method==='Target.setDiscoverTargets'){for(const t of await this.targets(sid))this.emit(c,{method:'Target.targetCreated',params:{targetInfo:t}});return {}}
   if(method==='Target.setAutoAttach'){c.auto=params.autoAttach;return {}}
   if(method==='Target.attachToBrowserTarget'){const id=crypto.randomUUID();c.sessions.set(id,{browser:true});return {sessionId:id}}
   if(method==='Target.attachToTarget')return {sessionId:await this.attach(c,params.targetId)};
   if(method==='AgentKit.attach'){await this.attach(c,params.targetId,true);return {}}
   if(method==='AgentKit.captureScreenshot'){
    const id=await this.attach(c,params.targetId);
    // Optional scale (0,1] shrinks the capture inside Chrome, so hosts need no image library.
    const scale=params.scale;if(scale!==undefined&&!(typeof scale==='number'&&scale>0&&scale<=1))throw Error('Screenshot scale must be within (0, 1]');
    try{const tab={tabId:c.sessions.get(id).tab};let clip;
     if(scale!==undefined&&scale<1){const v=(await this.api.debugger.sendCommand(tab,'Page.getLayoutMetrics',{})).cssVisualViewport;clip={x:v.pageX,y:v.pageY,width:v.clientWidth,height:v.clientHeight,scale};}
     return await this.api.debugger.sendCommand(tab,'Page.captureScreenshot',{format:'png',captureBeyondViewport:false,...(clip?{clip}:{})})}
    finally{c.sessions.delete(id)}
   }
   if(method==='AgentKit.reload'){
    const tab=await this.tabs.get(await this.resolve(params.targetId),sid);
    if(this.revoked.has(tab.id))throw Error('Control cancelled by user; resume in extension');
    await this.api.tabs.reload(tab.id,{bypassCache:params.bypassCache===true});return {targetId:params.targetId,reloaded:true};
   }
   if(method==='Target.createTarget'){
    if(params.browserContextId&&params.browserContextId!=='default')throw Error('Unknown profile');
    const tab=await this.tabs.open(params.url,sid);
    // tabs.create may resolve before the debugger target appears. Wait for this exact tab;
    // never create a second tab or adopt a different target after a partial success.
    let targetId;
    for(let attempt=0;attempt<40;attempt++){
     const targets=await this.api.debugger.getTargets();const target=targets.find(t=>t.tabId===tab.id);
     if(target){targetId=target.id;this.targetIds.set(tab.id,targetId);break}
     await new Promise(r=>setTimeout(r,50));
    }
    if(!targetId)throw Error('Created tab target is not available; inspect before retry');
    if(c.auto)await this.attach(c,targetId,true);return {targetId};
   }
   if(method==='Target.closeTarget'){await this.tabs.close(await this.resolve(params.targetId),sid);return {success:true}}
   if(method==='Target.detachFromTarget'){c.sessions.delete(params.sessionId);return {}}
   if(['Browser.setDownloadBehavior','Browser.cancelDownload','Browser.close','Target.activateTarget','Target.createBrowserContext','Target.disposeBrowserContext'].includes(method)){
    // Downloads retain this profile's user-configured directory; do not redirect globally.
    if(method==='Browser.setDownloadBehavior')return {};
    throw Error('Unsupported browser-wide operation; no focus or profile changes permitted');
   }
   throw Error('Unsupported browser command: '+method);
  }
  await this.tabs.get(session.tab,sid);
  if(method==='Target.getTargetInfo')return {targetInfo:this.info(await this.api.tabs.get(session.tab))};
  if(method==='Page.bringToFront')return {}; // Playwright may request this; physical focus never changes.
  if(method==='Browser.getWindowForTarget'){const t=await this.api.tabs.get(session.tab);return {windowId:t.windowId,bounds:{windowState:'normal'}}}
  if(method==='Browser.setWindowBounds')throw Error('Window focus/size changes are not allowed');
  if(method==='AgentKit.fitViewport')return this.fitViewport(session.tab);
  if(method==='Page.navigate'){
   const u=new URL(params.url);if(!['http:','https:','about:'].includes(u.protocol)||u.username||u.password||(u.protocol==='about:'&&params.url!=='about:blank'))throw Error('Unsupported navigation URL');
  }
  return this.api.debugger.sendCommand({tabId:session.tab,...(session.child?{sessionId:session.child}:{})},method,params);
 }
 // A background tab keeps the size it had when it was created or last shown; Chrome resizes it
 // only when it comes to the front. Work tabs stay in the background, so size them to what the
 // window shows now (the active tab's size) without focusing anything.
 async fitViewport(tabId){
  const tab=await this.api.tabs.get(tabId),target={tabId};
  if(tab.active){await this.api.debugger.sendCommand(target,'Emulation.clearDeviceMetricsOverride',{});return {fitted:false,active:true}}
  const [shown]=await this.api.tabs.query({active:true,windowId:tab.windowId});
  if(!(shown?.width>0&&shown?.height>0))return {fitted:false,active:false};
  await this.api.debugger.sendCommand(target,'Emulation.setDeviceMetricsOverride',{width:shown.width,height:shown.height,deviceScaleFactor:0,mobile:false});
  return {fitted:true,active:false,width:shown.width,height:shown.height};
 }
 async finishSession(sid){
  const c=this.clients.get(sid);if(!c)return;
  const tabs=new Set();
  // Work can end while its transport remains connected. Keep browser aliases
  // alive and notify the client before removing page sessions it may cache.
  for(const [id,s] of [...c.sessions]){
   if(s.browser)continue;
   c.sessions.delete(id);if(s.tab)tabs.add(s.tab);
   if(!s.child)this.emit(c,{method:'Target.detachedFromTarget',params:{sessionId:id,targetId:this.targetIds.get(s.tab)}});
  }
  for(const tab of tabs){
   const inUse=[...this.clients.values()].some(client=>[...client.sessions.values()].some(s=>s.tab===tab));
   if(inUse)continue;
   try{await this.api.debugger.detach({tabId:tab})}catch{}
   this.attached.delete(tab);
  }
 }
 async dispose(sid){const c=this.clients.get(sid);if(!c)return;await this.finishSession(sid);this.clients.delete(sid);c.wake?.();}
 async disposeAll(){await Promise.all([...this.clients.keys()].map(sid=>this.dispose(sid)))}
}
