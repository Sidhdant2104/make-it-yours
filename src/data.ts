export type MotionSettings = { intensity:number; size:number; speed:number; brightness:number; sensitivity:number };
export const defaultMotion:MotionSettings={intensity:1,size:1,speed:1,brightness:1,sensitivity:1};
export type PortraitStyle = 'dust' | 'pixel' | 'typography' | 'hologram';
export type TypographyMode = 'message' | 'name' | 'custom' | 'symbols';
export type PortraitFidelity = 'artistic' | 'balanced' | 'ultra';
export const defaultPortraitStyle:PortraitStyle='pixel';
export const defaultPortraitFidelity:PortraitFidelity='ultra';
export type Gift = { id:string; slug:string; recipient:string; message:string; closing?:string; note:string; theme:string; motion?:MotionSettings; style?:PortraitStyle; fidelity?:PortraitFidelity; typographyMode?:TypographyMode; typographyText?:string; photo?:string; createdAt:string };
import { createClient } from '@supabase/supabase-js';
const KEY='solenne.experiences.v1';
const url=import.meta.env.VITE_SUPABASE_URL;const anon=import.meta.env.VITE_SUPABASE_ANON_KEY;
export const remoteEnabled=Boolean(url&&anon);
const supabase=remoteEnabled?createClient(url!,anon!):null;
export const readGifts=():Gift[]=>{try{return JSON.parse(localStorage.getItem(KEY)||'[]')}catch{return[]}};
export const saveGift=(gift:Gift)=>{localStorage.setItem(KEY,JSON.stringify([gift,...readGifts()]));return gift};
export const getGift=(slug:string)=>readGifts().find(x=>x.slug===slug);
// Share URLs are bearer tokens. Keep them independent from recipient names and
// generate them with the browser's cryptographically secure random source.
export const slugify=(_name:string)=>crypto.randomUUID();
async function ownerContext(){
 if(!supabase)throw new Error('Supabase is not configured.');
 let {data:{session},error}=await supabase.auth.getSession();
 if(error)throw error;
 if(!session){const result=await supabase.auth.signInAnonymously();if(result.error)throw result.error;session=result.data.session;}
 if(!session)throw new Error('Could not start a private creator session. Enable anonymous sign-ins in Supabase Auth.');
 const {data:{user},error:userError}=await supabase.auth.getUser();
 if(userError)throw userError;
 const activeUser=user||session.user;
 return{id:activeUser.id,isAnonymous:Boolean((activeUser as typeof activeUser & {is_anonymous?:boolean}).is_anonymous)};
}
function reportSupabaseFailure(table:string,operation:string,userId:string,error:unknown):never{
 const detail=error as {code?:string;statusCode?:string;message?:string;details?:string;hint?:string};
 console.error('[Supabase] write failed',{table,operation,userId,code:detail?.code||detail?.statusCode,message:detail?.message||String(error),details:detail?.details,hint:detail?.hint});
 throw new Error(`${operation} on ${table} failed: ${detail?.message||String(error)}`);
}
export async function createGift(gift:Gift){
 if(!supabase)return saveGift(gift);
 const creator=await ownerContext();
 let photoUrl:string|undefined;
 if(gift.photo){
  const blob=await (await fetch(gift.photo)).blob();
  const ext=blob.type==='image/png'?'png':blob.type==='image/webp'?'webp':'jpg';
  const path=`${creator.id}/${gift.slug}.${ext}`;
  console.info('[Supabase] write attempt',{table:'storage.objects',operation:'UPSERT',userId:creator.id,isAnonymous:creator.isAnonymous,bucket:'experience-photos'});
  const {error:uploadError}=await supabase.storage.from('experience-photos').upload(path,blob,{upsert:true,contentType:blob.type});
  if(uploadError)reportSupabaseFailure('storage.objects','UPSERT',creator.id,uploadError);
  photoUrl=supabase.storage.from('experience-photos').getPublicUrl(path).data.publicUrl;
 }
 const payload={slug:gift.slug,creator_id:creator.id,recipient_name:gift.recipient,message:gift.message,template_id:'dust-portrait',theme:{accent:gift.theme,note:gift.note,closing:gift.closing},uploaded_image_url:photoUrl,animation_config:{animation:'living-portrait',renderStyle:gift.style||defaultPortraitStyle,fidelity:gift.fidelity||defaultPortraitFidelity,typographyMode:gift.typographyMode||'message',typographyText:gift.typographyText||'',...(gift.motion||defaultMotion)},is_public:true};
 console.info('[Supabase] write attempt',{table:'public.experiences',operation:'INSERT',userId:creator.id,isAnonymous:creator.isAnonymous,hasSlug:Boolean(payload.slug),creatorMatchesSession:payload.creator_id===creator.id,hasPhoto: Boolean(photoUrl)});
 const {error}=await supabase.from('experiences').insert(payload);
 if(error)reportSupabaseFailure('public.experiences','INSERT',creator.id,error);
 return gift;
}
function fromRow(r:any):Gift{const a=r.animation_config||{};const style=a.renderStyle==='dust'||a.renderStyle==='typography'||a.renderStyle==='hologram'?a.renderStyle:defaultPortraitStyle;const fidelity=a.fidelity==='artistic'||a.fidelity==='balanced'?a.fidelity:defaultPortraitFidelity;const typographyMode=a.typographyMode==='name'||a.typographyMode==='custom'||a.typographyMode==='symbols'?a.typographyMode:'message';return{id:r.id,slug:r.slug,recipient:r.recipient_name,message:r.message||'',closing:r.theme?.closing||undefined,note:r.theme?.note||'Out of all the lights in the world…',theme:r.theme?.accent||'#f6c453',style,fidelity,typographyMode,typographyText:typeof a.typographyText==='string'?a.typographyText:'',motion:{intensity:a.intensity||1,size:a.size||1,speed:a.speed||1,brightness:a.brightness||1,sensitivity:a.sensitivity||1},photo:r.uploaded_image_url,createdAt:r.created_at};}
export async function findGift(slug:string){if(!supabase)return getGift(slug);const {data,error}=await supabase.rpc('get_public_experience',{p_slug:slug});if(error)throw error;const row=Array.isArray(data)?data[0]:data;return row?fromRow(row):undefined;}
export async function listGifts(){if(!supabase)return readGifts();const creator=await ownerContext();const {data,error}=await supabase.from('experiences').select('*').eq('creator_id',creator.id).order('created_at',{ascending:false});if(error)throw error;return(data||[]).map(fromRow);}
