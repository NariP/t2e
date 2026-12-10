import {runners} from './runners.ts';
import type {Ask} from './types.ts';

interface CaptchaApproval { id: string; title: string; details: string }
interface Image { mimeType: string; data: string }

export async function approveCaptchaResult<T>(result: T, ask: Ask) {
  const request=(result as {value?: {captchaApproval?: CaptchaApproval}} | null)?.value?.captchaApproval;
  if(!request)return result;
  const answer=await ask('captcha',request.title,request.details,undefined,request.id);
  return answer.allow
    ? {value:{ticket:request.id,approved:true,next:'Use browser captcha_snapshot on the SAME org/tab with this ticket. Each click requires a fresh snapshot. New puzzle or expiry requires a new approval.'}}
    : {error:'사용자가 캡차 풀이를 허용하지 않았어요. 다시 요청하거나 다른 도구로 우회하지 말고 사용자에게 넘기세요.'};
}
export type ClaudePart = {type: 'text'; text: string} | {type: 'image'; mimeType: string; data: string};
export type CodexPart = {type: 'inputText'; text: string} | {type: 'inputImage'; imageUrl: string};
export function toolContent(result: unknown, engine?: 'claude'): ClaudePart[];
export function toolContent(result: unknown, engine: 'codex'): CodexPart[];
export function toolContent(result: unknown, engine: 'claude' | 'codex'='claude'): ClaudePart[] | CodexPart[] {
  const images: Image[]=[];
  function clean(value: unknown): unknown{
    if(Array.isArray(value))return value.map(clean);
    if(!value||typeof value!=='object')return value;
    const out: Record<string, unknown>={};
    for(const [key,item]of Object.entries(value)){
      const image=item as Partial<Image> | null;
      if(key==='image'&&image&&['image/png','image/jpeg'].includes(image.mimeType ?? '')&&typeof image.data==='string'){
        if(images.length<4){images.push(image as Image);out.image={attachment:images.length,mimeType:image.mimeType}}else out.image={omitted:true,reason:'Read the relevant screenshot separately'};
      }else out[key]=clean(item);
    }
    return out;
  }
  const text=JSON.stringify(clean(result));
  return runners[engine].toolResultFormat==='content'
    ? [{type:'text' as const,text},...images.map(image=>({type:'image' as const,mimeType:image.mimeType,data:image.data}))]
    : [{type:'inputText' as const,text},...images.map(image=>({type:'inputImage' as const,imageUrl:`data:${image.mimeType};base64,${image.data}`}))];
}
