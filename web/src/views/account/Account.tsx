import { createSignal, onCleanup, onMount, For, Show, Switch, Match } from "solid-js";
import { Button, Surface } from "@/controls";
import { identityRequest, issue, record } from "@/services/auth";
import type { ApiResult } from "@/services/auth";
import type { Viewer } from "@/services/account";

type Field = { key: string; label: string; type?: string; autocomplete?: string; optional?: boolean; min?: number };
const address: Field = { key: "email", label: "Email address", type: "email", autocomplete: "email" };
const password: Field = { key: "password", label: "Password", type: "password", autocomplete: "current-password" };
const newPassword: Field = { ...password, label: "New password", autocomplete: "new-password", min: 12 };
const proof: Field = { key: "token", label: "One-time code", autocomplete: "one-time-code" };
const factor: Field = { key: "code", label: "Authenticator or recovery code", autocomplete: "one-time-code" };
const message = (text: string) => <p role="status" class="auth-message">{text}</p>;

function Form(props: { fields: Field[]; title: string; action: (body: Record<string,string>, signal: AbortSignal) => Promise<void>; note?: string }) {
  const [busy, setBusy] = createSignal(false);
  let current: AbortController | undefined;
  onCleanup(() => current?.abort());
  return <form class="auth-form" onSubmit={async (event) => {
    event.preventDefault();
    if (busy()) return;
    const form = event.currentTarget;
    const body: Record<string,string> = {};
    for (const [key,value] of new FormData(form)) if (typeof value === "string" && value !== "") body[key] = value;
    setBusy(true);
    current = new AbortController();
    try { await props.action(body,current.signal); }
    finally { if (!current.signal.aborted) { form.reset(); setBusy(false); } }
  }}>
    <Show when={props.note}><p class="muted">{props.note}</p></Show>
    <For each={props.fields}>{(field) => <label class="field">
      <span>{field.label}</span>
      <input class="input field-input" name={field.key} type={field.type ?? "text"} autocomplete={field.autocomplete ?? "off"} minLength={field.min} maxLength={field.key==="password" ? 512 : 254} required={!field.optional} spellcheck={false} autocapitalize="off"/>
    </label>}</For>
    <Button type="submit" variant="primary" busy={busy()}>{props.title}</Button>
  </form>;
}

function Guest(props: { refresh: () => void }) {
  const [tab,setTab]=createSignal<"signin"|"register"|"verify"|"recover"|"reset"|"resend"|"factor">("signin");
  const [feedback,setFeedback]=createSignal("");
  const [challenge,setChallenge]=createSignal("");
  const [mode,setMode]=createSignal("loading");
  const controller = new AbortController();
  onCleanup(()=>{controller.abort();setChallenge("");});
  onMount(async()=>{
    const r=await identityRequest("registration","GET",undefined,controller.signal);
    if (!controller.signal.aborted) setMode(r.ok ? String(record(r.data).mode) : "unavailable");
  });
  const switchTab=(value: ReturnType<typeof tab>) => { setTab(value); setFeedback(""); if(value!=="factor")setChallenge(""); };
  function action(path:string, next?:(r:ApiResult)=>void, success?:string) {
    return async (body:Record<string,string>,signal:AbortSignal)=>{
      setFeedback("");
      const r=await identityRequest(path,"POST",body,signal);
      if (signal.aborted) return;
      if (!r.ok) { setFeedback(issue(r.status)); return; }
      next?.(r);
      if(success) setFeedback(success);
    };
  }
  return <Surface class="auth-surface">
    <div class="auth-tabs" aria-label="Account options">
      <Button variant={tab()==="signin"||tab()==="factor"?"primary":"quiet"} onClick={()=>switchTab("signin")}>Sign in</Button>
      <Button variant={tab()==="register"||tab()==="verify"||tab()==="resend"?"primary":"quiet"} onClick={()=>switchTab("register")}>Create account</Button>
      <Button variant={tab()==="recover"||tab()==="reset"?"primary":"quiet"} onClick={()=>switchTab("recover")}>Recover access</Button>
    </div>
    <Show when={feedback()}>{message(feedback())}</Show>
    <Switch>
      <Match when={tab()==="signin"}>
        <h2>Sign in</h2>
        <Form fields={[{key:"identity",label:"Handle or email",autocomplete:"username"},password]} title="Sign in" action={action("sessions",r=>{
          const payload=record(r.data);
          if(payload.status==="factor_required" && typeof payload.token==="string"){setChallenge(payload.token);setTab("factor");}
          else props.refresh();
        })}/>
      </Match>
      <Match when={tab()==="factor"}>
        <h2>Two-factor authentication</h2>
        <Form fields={[factor]} title="Confirm" action={async(body,signal)=>{
          const r=await identityRequest("sessions/factor","POST",{token:challenge(),code:body.code??""},signal);
          if(signal.aborted)return;
          if(r.ok){setChallenge("");props.refresh();}else setFeedback(issue(r.status));
        }}/>
      </Match>
      <Match when={tab()==="register"}>
        <h2>Create account</h2>
        <Show when={mode()==="open"||mode()==="invite-only"} fallback={<p role="status">{mode()==="closed"?"Registration is closed. Existing accounts can recover access.":"Registration availability is being checked."}</p>}>
          <Form fields={[address,{key:"handle",label:"Handle",autocomplete:"username"},{key:"display_name",label:"Display name",autocomplete:"name"},{...newPassword,label:"Password"},...(mode()==="invite-only"?[{key:"invitation",label:"Invitation code"}]:[])]} title="Create account" note="Use at least 12 characters for your password." action={action("accounts",()=>setTab("verify"),"If the account can be created, a confirmation code will be sent.")}/>
        </Show>
        <button class="text-link" type="button" onClick={()=>switchTab("verify")}>Confirm an address</button>
      </Match>
      <Match when={tab()==="verify"}>
        <h2>Confirm your address</h2>
        <Form fields={[proof]} title="Confirm address" action={action("verifications",()=>setTab("signin"),"Address confirmed. You can now sign in.")}/>
        <button class="text-link" type="button" onClick={()=>switchTab("resend")}>Send another code</button>
      </Match>
      <Match when={tab()==="resend"}>
        <h2>Request a new confirmation code</h2>
        <Form fields={[address]} title="Send code" action={action("verifications/resend",()=>setTab("verify"),"If confirmation is needed, a new code will be sent.")}/>
      </Match>
      <Match when={tab()==="recover"}>
        <h2>Recover access</h2>
        <Form fields={[address]} title="Send reset code" action={action("recovery",()=>setTab("reset"),"If the address belongs to an eligible account, a code will be sent.")}/>
        <button class="text-link" type="button" onClick={()=>switchTab("reset")}>I have a reset code</button>
      </Match>
      <Match when={tab()==="reset"}>
        <h2>Reset password</h2>
        <Form fields={[proof,newPassword]} title="Reset password" action={action("recovery/complete",()=>setTab("signin"),"Password reset. Previous sessions have been revoked.")}/>
      </Match>
    </Switch>
  </Surface>;
}
type Session = { id: string; current: boolean; created_at: number; last_seen_at: number; expires_at: number };
type Invitation = { id: string; status: string; expires_at: number };
function date(seconds:number){return new Date(seconds*1000).toLocaleString(undefined,{dateStyle:"medium",timeStyle:"short"});}
function Security(props:{refresh:()=>void}) {
  const [security,setSecurity]=createSignal<Record<string,unknown>>({});
  const [sessions,setSessions]=createSignal<Session[]>([]);
  const [invites,setInvites]=createSignal<Invitation[]>([]);
  const [feedback,setFeedback]=createSignal("");
  const [seed,setSeed]=createSignal("");
  const [codes,setCodes]=createSignal<string[]>([]);
  const [invitation,setInvitation]=createSignal("");
  const [busy,setBusy]=createSignal(false);
  const controller=new AbortController();
  onCleanup(()=>{controller.abort();setSeed("");setCodes([]);setInvitation("");});
  async function load() {
    const r=await Promise.all(["security","sessions","invitations"].map(p=>identityRequest(p,"GET",undefined,controller.signal)));
    if(controller.signal.aborted)return;
    if(r.some(x=>x.status===401)){props.refresh();return;}
    if(!r.every(x=>x.ok)){setFeedback("Account details could not be loaded.");return;}
    setSecurity(record(r[0]?.data));
    const s=record(r[1]?.data).sessions;
    const i=record(r[2]?.data).invitations;
    setSessions(Array.isArray(s)?s:[]);
    setInvites(Array.isArray(i)?i:[]);
  }
  onMount(()=>void load());
  function action(path:string, done?:(r:ApiResult)=>void, success?:string) {
    return async (body:Record<string,string>,signal:AbortSignal)=>{
      setFeedback("");
      const r=await identityRequest(path,"POST",body,signal);
      if(signal.aborted)return;
      if(!r.ok){setFeedback(issue(r.status));return;}
      done?.(r);
      if(success)setFeedback(success);
    };
  }
  async function remove(path:string, current=false) {
    if(busy())return;
    setBusy(true);setFeedback("");
    try {
      const r=await identityRequest(path,"DELETE",undefined,controller.signal);
      if(controller.signal.aborted)return;
      if(!r.ok){setFeedback(issue(r.status));return;}
      if(current)props.refresh();else await load();
    } finally {setBusy(false);}
  }
  async function simple(path:string, done:(r:ApiResult)=>void){
    if(busy())return;
    setBusy(true);try{await action(path,done)({},controller.signal);}finally{setBusy(false);}
  }
  return <div class="screen">
    <Show when={feedback()}>{message(feedback())}</Show>
    <Show when={codes().length>0} fallback={<>
      <Surface>
        <h2 id="sessions">Active sessions</h2>
        <ul class="collection auth-list"><For each={sessions()}>{s=><li><div><strong>{s.current?"Current session":"Other session"}</strong><p>Last active: {date(s.last_seen_at)}</p><p>Expires: {date(s.expires_at)}</p></div><Button busy={busy()} onClick={()=>void remove("sessions/"+s.id,s.current)}>Sign out</Button></li>}</For></ul>
        <Button busy={busy()} onClick={()=>{if(confirm("Sign out of every session?"))void simple("sessions/logout-all",props.refresh);}}>Sign out everywhere</Button>
      </Surface>
      <Surface>
        <h2>Confirm your identity</h2>
        <p>Credential changes require recent authentication.</p>
        <Form fields={[password,{...factor,key:"factor",optional:security().factor_enabled!==true}]} title="Confirm identity" action={action("sessions/reauth",props.refresh)}/>
      </Surface>
      <Surface>
        <h2>Sign-in address</h2>
        <p>{typeof security().email==="string" ? String(security().email) : "Loading address…"}</p>
        <Form fields={[{...address,label:"New email address"}]} title="Send confirmation" action={action("credentials/email",undefined,"If the address is available, a confirmation code will be sent.")}/>
        <Form fields={[proof]} title="Confirm new address" action={action("credentials/email/confirm",props.refresh)}/>
      </Surface>
      <Surface>
        <h2>Password</h2>
        <Form fields={[newPassword]} title="Change password" note="Use at least 12 characters." action={action("credentials/password",props.refresh)}/>
      </Surface>
      <Surface>
        <h2>Two-factor authentication</h2>
        <Switch>
          <Match when={security().factor_enabled===false}>
            <Show when={seed()} fallback={<Button busy={busy()} onClick={()=>void simple("factors/enrollment",r=>{const s=record(r.data).secret;if(typeof s==="string")setSeed(s);})}>Set up authenticator</Button>}>
              <p>Enter this secret into your authenticator. Use a time-based six-digit code with a 30-second period.</p>
              <code class="auth-secret">{seed()}</code>
              <Form fields={[{...factor,label:"Six-digit code"}]} title="Enable second factor" action={action("factors/confirm",r=>{
                const items=record(r.data).recovery_codes;
                if(Array.isArray(items)&&items.every(x=>typeof x==="string"))setCodes(items);
                setSeed("");
              })}/>
            </Show>
          </Match>
          <Match when={security().factor_enabled===true}>
            <p>Two-factor authentication is enabled.</p>
            <Show when={security().privileged!==true}><Form fields={[factor]} title="Disable second factor" action={action("factors/disable",props.refresh)}/></Show>
          </Match>
        </Switch>
      </Surface>
      <Surface>
        <h2>Invitations</h2>
        <Button busy={busy()} onClick={()=>void simple("invitations",r=>{const token=record(r.data).token;if(typeof token==="string")setInvitation(token);void load();})}>Create invitation</Button>
        <Show when={invitation()}><p>Share this one-time code with the person you invite.</p><code class="auth-secret">{invitation()}</code><Button onClick={()=>setInvitation("")}>Hide code</Button></Show>
        <ul class="collection auth-list"><For each={invites()}>{i=><li><div><strong>{i.status}</strong><p>Expires: {date(i.expires_at)}</p></div><Show when={i.status==="available"}><Button busy={busy()} onClick={()=>{setInvitation("");void remove("invitations/"+i.id);}}>Revoke</Button></Show></li>}</For></ul>
      </Surface>
    </>}>
      <Surface>
        <h2>Save your recovery codes</h2>
        <p>Each code works once. Keep them somewhere private. They are shown only now.</p>
        <ul class="collection recovery-codes"><For each={codes()}>{code=><li><code>{code}</code></li>}</For></ul>
        <Button variant="primary" onClick={()=>{setCodes([]);props.refresh();}}>I have saved my codes</Button>
      </Surface>
    </Show>
  </div>;
}

export default function Account(props:{ viewer:Viewer|undefined; refresh:()=>void; loading:boolean }) {
  return <div class="screen"><div class="screen-heading"><h1>Account</h1></div>
    <Switch>
      <Match when={props.viewer?.kind==="member"}><Security refresh={props.refresh}/></Match>
      <Match when={props.viewer?.kind==="anonymous"}><Guest refresh={props.refresh}/></Match>
      <Match when={!props.loading}><Surface><p>Session could not be checked.</p><Button onClick={props.refresh}>Check again</Button></Surface></Match>
      <Match when={props.loading}><Surface><p role="status">Checking session…</p></Surface></Match>
    </Switch>
  </div>;
}
