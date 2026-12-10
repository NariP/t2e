import {spawn,execFile} from 'node:child_process';
import {promisify} from 'node:util';
const exec=promisify(execFile),sleep=ms=>new Promise(r=>setTimeout(r,ms));
const sim=async(...args)=>(await exec('/usr/bin/xcrun',['simctl',...args],{timeout:120000,maxBuffer:8*1024*1024})).stdout;
const point=(x,y)=>{if(!Number.isFinite(x)||!Number.isFinite(y)||x<0||x>1||y<0||y>1)throw Error('화면 안의 좌표가 필요해요.');};
export class IOSDriver {
  constructor({touchBinary,captureBinary,chromeBinary,chromeRoot='/Library/Developer/DeviceKit/Chrome'}){this.touchBinary=touchBinary;this.captureBinary=captureBinary;this.chromeBinary=chromeBinary;this.chromeRoot=chromeRoot;this.appearances=new Map();}
  async appearance(typeId){
    if(!this.chromeBinary||!typeId)return null;
    if(!this.appearances.has(typeId))this.appearances.set(typeId,(async()=>{
      const types=JSON.parse(await sim('list','devicetypes','-j')).devicetypes;
      const type=types.find(v=>v.identifier===typeId);if(!type?.bundlePath)return null;
      const {stdout}=await exec(this.chromeBinary,[type.bundlePath+'/Contents/Resources/profile.plist',this.chromeRoot],{timeout:10000,maxBuffer:4*1024*1024});
      return JSON.parse(stdout);
    })().catch(()=>null));
    return this.appearances.get(typeId);
  }
  async list(){const v=JSON.parse(await sim('list','devices','available','-j'));return Object.values(v.devices).flat().map(d=>({id:d.udid,name:d.name,state:d.state,deviceTypeIdentifier:d.deviceTypeIdentifier}));}
  async connect(id){
    if(!/^[0-9a-f-]{36}$/i.test(id))throw Error('기기 ID 오류');
    const d=(await this.list()).find(d=>d.id===id);if(!d)throw Error('기기를 찾지 못했어요.');
    // Remember whether we booted it: only a simulator Soffy started is shut down again on close.
    const bootedHere=d.state!=='Booted';
    if(bootedHere){await sim('boot',id);await sim('bootstatus',id,'-b');}
    const touch=spawn(this.touchBinary,[id],{stdio:['pipe','pipe','pipe']});
    let ready=false,closed=false,buffer=Buffer.alloc(0),latest=null,seq=0,geometry=null,watcher=null,lastViewed=Date.now(),suspended=false;
    const pending=[];let ack='';
    touch.stdout.on('data',b=>{ack+=b;while(ack.includes('\n')){const n=ack.indexOf('\n'),line=ack.slice(0,n);ack=ack.slice(n+1);if(line==='ok')pending.shift()?.resolve();}});
    const terminate=()=>{closed=true;for(const p of pending.splice(0))p.reject(Error('입력 연결이 종료됐어요.'));};touch.on('exit',terminate);touch.on('error',terminate);
    await new Promise((resolve,reject)=>{const t=setTimeout(()=>reject(Error('iOS 입력 연결 시간 초과')),12000);touch.stderr.on('data',b=>{if(String(b).includes('touch-helper ready')){ready=true;clearTimeout(t);resolve();}});touch.once('error',e=>{clearTimeout(t);reject(e)});touch.once('exit',()=>{if(!ready){clearTimeout(t);reject(Error('이 Xcode에서 iOS 입력 연결을 시작하지 못했어요.'));}});}).catch(e=>{touch.kill();throw e;});
    const capture=spawn(this.captureBinary,['15',id,'jpeg'],{env:{...process.env,TAPFLOW_IOS_MAX_SIZE:'960',TAPFLOW_JPEG_QUALITY:'0.7'},stdio:['pipe','pipe','ignore']});
    capture.on('error',()=>{});
    capture.stdout.on('data',b=>{buffer=Buffer.concat([buffer,b]);while(buffer.length>=4){const n=buffer.readUInt32BE(0);if(n>8*1024*1024){capture.kill();buffer=Buffer.alloc(0);return;}if(buffer.length<n+4)break;const bytes=buffer.subarray(4,n+4);buffer=buffer.subarray(n+4);latest={bytes:Buffer.from(bytes),mime:'image/jpeg',frameId:++seq};const size=jpegSize(bytes);if(size&&(!geometry||geometry.width!==size.width||geometry.height!==size.height))geometry={...size,revision:(geometry?.revision||0)+1};}});
    function send(type,a=0,b=0,extra){if(closed)throw Error('입력 연결이 끊겼어요.');const v=Buffer.alloc(extra?17:9);v[0]=type;if([4,5,10,11].includes(type)){v.writeUInt32BE(a,1);v.writeUInt32BE(b,5);}else if(type===9){v[1]=a;v.writeUInt32BE(b,5);}else {v.writeFloatBE(a,1);v.writeFloatBE(b,5);if(extra){v.writeFloatBE(extra[0],9);v.writeFloatBE(extra[1],13);}}
      return new Promise((resolve,reject)=>{const timer=setTimeout(()=>{terminate();touch.kill();reject(Error('입력 결과를 확인하지 못했어요.'));},2500);pending.push({resolve:()=>{clearTimeout(timer);resolve();},reject:e=>{clearTimeout(timer);reject(e);}});touch.stdin.write(v,e=>{if(e)terminate();});});}
    const cancel=async()=>{if(!closed){await send(13);await send(8,0,0,[0,0]);}};
    const appearance=()=>this.appearance(d.deviceTypeIdentifier);
    const device={
      appearance,
      capabilities:{backgroundInput:true,backgroundCapture:true,touch:true,pinch:true,text:true,unicode:true,uiTree:false,install:false,rotate:false},
      get geometry(){return geometry;},
      async frame(){lastViewed=Date.now();if(suspended){suspended=false;const before=seq;capture.kill('SIGCONT');for(let i=0;i<20&&seq===before;i++)await sleep(50);}if(!latest)throw Error('화면을 준비하고 있어요.');return {...latest,geometry};},
      async observe(){return {coverage:'visible_screen',imageRequired:true,geometry,frameId:latest?.frameId,capabilities:this.capabilities};},
      async apps(){const raw=await sim('listapps',id);return Object.entries(JSON.parse(await stdinCommand('/usr/bin/plutil',['-convert','json','-o','-','-'],raw))).map(([id,v])=>({id,name:v.CFBundleDisplayName||v.CFBundleName||id})).slice(0,200);},
      async act(v,guard){
        const action=v.action;
        if(['tap','swipe','touch'].includes(action))point(v.x,v.y);
        if(action==='tap'){await send(1,v.x,v.y);await sleep(60);guard();await send(3);}
        else if(action==='touch'){if(!['down','move','up','cancel'].includes(v.phase))throw Error('제스처 단계 오류');await send({down:1,move:2,up:3,cancel:13}[v.phase],v.x,v.y);}
        else if(action==='swipe'){point(v.toX,v.toY);const count=12;await send(1,v.x,v.y);for(let i=1;i<=count;i++){await sleep(25);guard();await send(2,v.x+(v.toX-v.x)*i/count,v.y+(v.toY-v.y)*i/count);}await send(3);}
        else if(action==='pinch'){for(const p of [v.from1,v.from2,v.to1,v.to2])point(p?.x,p?.y);await send(6,v.from1.x,v.from1.y,[v.from2.x,v.from2.y]);for(let i=1;i<=12;i++){await sleep(25);guard();const lerp=(a,b)=>a+(b-a)*i/12;await send(7,lerp(v.from1.x,v.to1.x),lerp(v.from1.y,v.to1.y),[lerp(v.from2.x,v.to2.x),lerp(v.from2.y,v.to2.y)]);}await send(8,0,0,[0,0]);}
        else if(action==='text'){if(typeof v.text!=='string'||v.text.length>2000||v.text.includes('\0'))throw Error('입력은 2000자 이하입니다.');await stdinCommand('/usr/bin/xcrun',['simctl','pbcopy',id],v.text);guard();await send(9,8,25);await sleep(100);}
        else if(action==='key'){const keys={Enter:40,Backspace:42,Tab:43,Escape:41,ArrowRight:79,ArrowLeft:80,ArrowDown:81,ArrowUp:82};if(!(v.key in keys))throw Error('지원하지 않는 키예요.');await send(9,0,keys[v.key]);}
        else if(action==='home')await send(4,12,0x40);
        else if(action==='launch'){if(!/^[\w.-]{1,200}$/.test(v.appId||''))throw Error('앱 ID 오류');await sim('launch',id,v.appId);}
        else throw Error('지원하지 않는 동작이에요.');
        return {frameId:latest?.frameId,geometry};
      },cancel,
      async close(){clearInterval(watcher);await cancel().catch(()=>{});touch.stdin.end();if(suspended)capture.kill('SIGCONT');capture.stdin.end();capture.kill();touch.kill();if(bootedHere)await sim('shutdown',id).catch(()=>{});}
    };
    watcher=setInterval(()=>{if(!closed&&!suspended&&Date.now()-lastViewed>2500){capture.kill('SIGSTOP');suspended=true;}},2000).unref();return device;
  }
}
export function hid(c){if(/[a-z]/.test(c))return [0,c.charCodeAt(0)-93];if(/[A-Z]/.test(c))return [2,c.charCodeAt(0)-61];const plain='1234567890\n\u001b\b\t -=[]\\;\'`,./',shift='!@#$%^&*()_+{}|:\"~<>?';const codes=[30,31,32,33,34,35,36,37,38,39,40,41,42,43,44,45,46,47,48,49,51,52,53,54,55,56];const p=plain.indexOf(c);if(p>=0)return [0,codes[p]];const k=shift.indexOf(c);if(k>=0)return [2,[30,31,32,33,34,35,36,37,38,39,45,46,47,48,49,51,52,53,54,55,56][k]];throw Error('지원하지 않는 문자');}
function jpegSize(b){let p=2;while(p+9<b.length){if(b[p]!==255)break;const marker=b[p+1],len=b.readUInt16BE(p+2);if([192,193,194].includes(marker))return {height:b.readUInt16BE(p+5),width:b.readUInt16BE(p+7)};if(len<2)break;p+=2+len;}return null;}

function stdinCommand(binary,args,input){return new Promise((resolve,reject)=>{const p=spawn(binary,args,{stdio:['pipe','pipe','ignore']});let out='';const t=setTimeout(()=>{p.kill();reject(Error('기기 입력 시간 초과'));},10000);p.stdout.on('data',b=>{out+=b;if(out.length>8*1024*1024)p.kill();});p.on('error',e=>{clearTimeout(t);reject(e);});p.on('close',code=>{clearTimeout(t);code===0?resolve(out):reject(Error('기기 입력 실패'));});p.stdin.on('error',()=>{});p.stdin.end(input);});}
