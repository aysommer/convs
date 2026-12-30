import { record } from "./auth.ts";
export type Person = { id:string; handle:string; display_name?:string };
export type PeoplePage = { items:Person[]; next_offset?:number; visible_count?:number; visible_count_exact?:boolean };
export type FriendList = { id:string; name:string };
export type Relationship = { relationship:"none"|"incoming"|"outgoing"|"friends"; following:boolean; muted:boolean; blocked:boolean };
export type Action = "request"|"accept"|"decline"|"cancel"|"remove"|"follow"|"unfollow"|"block"|"unblock"|"mute"|"unmute"|"dismiss";
export function isId(v:unknown):v is string { return typeof v==="string"&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(v); }
export function parsePeople(value:unknown):PeoplePage|undefined{
  const x=record(value);
  if(!Array.isArray(x.items)||x.items.length>50)return;
  const items:Person[]=[];
  for(const entry of x.items){
    const p=record(entry);
    if(!isId(p.id)||typeof p.handle!=="string"||!/^[a-z0-9_]{3,32}$/.test(p.handle))return;
    items.push({id:p.id,handle:p.handle,...(typeof p.display_name==="string"?{display_name:p.display_name}:{})});
  }
  return {items,...(typeof x.visible_count==="number"&&x.visible_count===items.length&&typeof x.visible_count_exact==="boolean"?{visible_count:x.visible_count,visible_count_exact:x.visible_count_exact}:{}),...(typeof x.next_offset==="number"&&Number.isInteger(x.next_offset)&&x.next_offset>0&&x.next_offset<=10000?{next_offset:x.next_offset}:{})};
}
export function parseLists(value:unknown):FriendList[]|undefined{
  const x=record(value);
  if(!Array.isArray(x.items)||x.items.length>50)return;
  const items:FriendList[]=[];
  for(const item of x.items){const p=record(item);if(!isId(p.id)||typeof p.name!=="string")return;items.push({id:p.id,name:p.name});}
  return items;
}
export function parseRelationship(value:unknown):Relationship|undefined{
  const x=record(value);
  if(x.relationship!=="none"&&x.relationship!=="incoming"&&x.relationship!=="outgoing"&&x.relationship!=="friends")return;
  if(typeof x.following!=="boolean"||typeof x.muted!=="boolean"||typeof x.blocked!=="boolean")return;
  return {relationship:x.relationship,following:x.following,muted:x.muted,blocked:x.blocked};
}
export function peoplePath(base:string,kind:string,q:string,offset=0){return base+"?"+new URLSearchParams({kind,q,offset:String(offset)});}
