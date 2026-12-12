import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

export const OUTPUT_LIMIT=24000;
const HEAD=6000,TAIL=2000,KEEP=1500;
const pictures=new Set(['image','captchaApproval']);
const size=(value: unknown): number=>JSON.stringify(value)?.length ?? 0;
const withoutImages=(value: unknown): unknown=>{
 if(Array.isArray(value))return value.map(withoutImages);
 if(!value||typeof value!=='object')return value;
 return Object.fromEntries(Object.entries(value).map(([key,item])=>[key,key==='image'?null:withoutImages(item)]));
};
const preview=(text: string): string=>`${text.slice(0,HEAD)}\n…[${text.length-HEAD-TAIL} characters omitted]…\n${text.slice(-TAIL)}`;

export class OutputGuard{
 private dir: string | undefined;
 private count=0;
 limit<T>(result: T): T{
  if(!result||typeof result!=='object')return result;
  const plain=withoutImages(result);
  const totalChars=size(plain);
  if(totalChars<=OUTPUT_LIMIT)return result;
  const file=this.save(JSON.stringify(plain));
  const outputLimit={totalChars,...(file?{file}:{}),next:'Only the start and end are shown. Ask again with a narrower query, range or id, or read the part you need from file. Do not repeat the same call.'};
  const cut=this.shrink(result,OUTPUT_LIMIT-KEEP);
  return (Array.isArray(result)?{items:cut,outputLimit}:{...cut as object,outputLimit}) as T;
 }
 close(): void{
  if(this.dir)rmSync(this.dir,{recursive:true,force:true});
  this.dir=undefined;
 }
 private shrink(value: unknown,room: number): unknown{
  if(Array.isArray(value))return preview(JSON.stringify(withoutImages(value)));
  if(typeof value==='string')return value.length>HEAD+TAIL?preview(value):value;
  if(!value||typeof value!=='object')return value;
  const out: Record<string,unknown>={...value};
  const order=Object.keys(out).filter(key=>!pictures.has(key)).sort((a,b)=>size(withoutImages(out[b]))-size(withoutImages(out[a])));
  for(const key of order){
   const rest=size(withoutImages(out));
   if(rest<=room)return out;
   const item=out[key];
   const own=size(withoutImages(item));
   out[key]=item&&typeof item==='object'&&!Array.isArray(item)?this.shrink(item,Math.max(room-(rest-own),0)):this.shrink(item,0);
  }
  if(size(withoutImages(out))<=room)return out;
  const kept=Object.fromEntries(Object.entries(out).filter(([key])=>pictures.has(key)));
  return {...kept,preview:preview(JSON.stringify(withoutImages(value)))};
 }
 private save(text: string): string | undefined{
  try{
   this.dir??=mkdtempSync(join(tmpdir(),'t2e-output-'));
   const file=join(this.dir,`result-${++this.count}.json`);
   writeFileSync(file,text,{mode:0o600});
   return file;
  }catch{return undefined;}
 }
}
