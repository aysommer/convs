import { record } from "./auth.ts";
import { isId } from "./connections.ts";
import type { ThemePreference } from "./theme.ts";

export const profileFields = [
  ["status", "Status", 160], ["biography", "About", 4096], ["city", "City", 120],
  ["birthday", "Birthday", 10], ["education", "Education", 512], ["work", "Work", 512],
  ["interests", "Interests", 1024], ["contacts", "Contacts", 512],
] as const;
export type FieldKey = typeof profileFields[number][0];
export type Fields = Record<FieldKey, string>;
export type Audience = "private" | "friends" | "members" | "public";
export type PreviewRole = "guest" | "member" | "friend";
export const audienceOptions = [
  {value:"private",label:"Only me"}, {value:"friends",label:"Friends"},
  {value:"members",label:"Signed-in members"}, {value:"public",label:"Everyone"},
] as const;
export const visibilityFields = [["display_name","Name"], ...profileFields.map(([key,label])=>[key,label] as const), ["portrait","Portrait"], ["friends","Friends list"], ["albums","Albums"], ["posts","Posts"]] as const;
export const interactions = [
  ["write","Write on my wall"], ["comment","Comment on my posts"], ["invite","Invite me"],
  ["message","Send me messages"], ["tag","Tag me"], ["call","Call me"],
] as const;
export type Privacy = {
  guest_visible:boolean; directory_visible:boolean;
  audiences:Record<string,Audience>; interactions:Record<string,Audience>; list_rules:Record<string,string>;
};
export type OwnProfile = {
  id:string; handle:string; display_name:string; revision:number; fields:Fields; privacy:Privacy;
};
export type PublicProfile = { id:string; handle:string; fields:Partial<Record<FieldKey|"display_name",string>> };
export type Preferences = { theme:ThemePreference; message_alerts:boolean; social_alerts:boolean };
export type Settings = {revision:number; preferences:Preferences};
const isAudience=(value:unknown):value is Audience=>value==="private"||value==="friends"||value==="members"||value==="public";
function revision(value:unknown):value is number { return typeof value==="number"&&Number.isSafeInteger(value)&&value>=1; }
export function parseOwnProfile(value:unknown):OwnProfile|undefined {
  const x=record(value), f=record(x.fields), p=record(x.privacy);
  if(typeof x.id!=="string"||typeof x.handle!=="string"||typeof x.display_name!=="string"||!revision(x.revision)||typeof p.guest_visible!=="boolean"||typeof p.directory_visible!=="boolean")return;
  const fields={} as Fields;
  for(const [key] of profileFields){if(typeof f[key]!=="string")return;fields[key]=f[key];}
  const audiences:Record<string,Audience>={}, actions:Record<string,Audience>={};
  for(const [key] of visibilityFields){ const a=record(p.audiences)[key];if(isAudience(a))audiences[key]=a; }
  for(const [key] of interactions){ const a=record(p.interactions)[key];if(isAudience(a)&&a!=="public")actions[key]=a; }
  const list_rules:Record<string,string>={};
  for(const [key] of visibilityFields){const rule=record(p.list_rules)["field:"+key];if(isId(rule))list_rules["field:"+key]=rule;}
  for(const [key] of interactions){const rule=record(p.list_rules)["action:"+key];if(isId(rule))list_rules["action:"+key]=rule;}
  return {id:x.id,handle:x.handle,display_name:x.display_name,revision:x.revision,fields,privacy:{guest_visible:p.guest_visible,directory_visible:p.directory_visible,audiences,interactions:actions,list_rules}};
}
export function parsePublicProfile(value:unknown):PublicProfile|undefined {
  const x=record(value),f=record(x.fields);
  if(typeof x.id!=="string"||typeof x.handle!=="string")return;
  const fields:PublicProfile["fields"]={};
  if(typeof f.display_name==="string")fields.display_name=f.display_name;
  for(const [key] of profileFields)if(typeof f[key]==="string"&&f[key])fields[key]=f[key];
  return {id:x.id,handle:x.handle,fields};
}
export function parseSettings(value:unknown):Settings|undefined {
  const x=record(value),p=record(x.preferences);
  if(!revision(x.revision)||!["light","dark","system"].includes(String(p.theme))||typeof p.message_alerts!=="boolean"||typeof p.social_alerts!=="boolean")return;
  return {revision:x.revision,preferences:{theme:p.theme as ThemePreference,message_alerts:p.message_alerts,social_alerts:p.social_alerts}};
}
export function audienceLabel(value:Audience|undefined):string {return audienceOptions.find(x=>x.value===(value??"private"))?.label??"Only me";}
export function profileHandle(path:string):string|undefined {
  return /^\/profiles\/([a-z0-9_]{3,32})\/?$/.exec(path)?.[1];
}
