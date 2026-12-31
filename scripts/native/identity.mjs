import { testPhotos } from "./photos.mjs";
import { createServer } from "node:net";
import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import { createHmac } from "node:crypto";
import assert from "node:assert/strict";
import { testProfiles } from "./profiles.mjs";
import {testModeration} from "./moderation.mjs";
import { testConnections } from "./connections.mjs";

export async function testMailSink() {
  const messages = [];
  const connections = new Set();
  const server = createServer(socket => {
    connections.add(socket);
    socket.on("close",()=>connections.delete(socket));
    socket.on("error",()=>{});
    let buffer="", data=false, body="", recipient="";
    socket.write("220 local.test ESMTP\r\n");
    socket.on("data", bytes=>{
      buffer+=bytes.toString();
      for(let pos; (pos=buffer.indexOf("\r\n"))>=0;){
        const line=buffer.slice(0,pos);buffer=buffer.slice(pos+2);
        if(data){
          if(line==="."){messages.push({recipient,body});data=false;body="";socket.write("250 OK\r\n");}
          else body+=line+"\r\n";
        }else if(/^EHLO|^HELO/i.test(line))socket.write("250-local.test\r\n250 8BITMIME\r\n");
        else if(/^RCPT TO:/i.test(line)){recipient=line.toLowerCase();socket.write("250 OK\r\n");}
        else if(/^DATA$/i.test(line)){data=true;socket.write("354 Send message\r\n");}
        else if(/^QUIT$/i.test(line)){socket.end("221 Bye\r\n");}
        else socket.write("250 OK\r\n");
      }
    });
  });
  server.listen(0,"127.0.0.1");await once(server,"listening");
  return { port:server.address().port,messages,close(){for(const s of connections)s.destroy();server.close();},
    async code(address,subject,after=0){
      for(let i=0;i<60;i++){
        const match=messages.slice(after).find(m=>m.recipient.includes(address)&&m.body.includes(subject));
        if(match){
          const token=match.body.replace(/=\r\n/g,"").match(/\b[a-f0-9]{64}\b/);
          if(token)return token[0];
        }
        await sleep(250);
      }
      throw Error("Confirmation mail not delivered");
    },
    async notice(address,subject){
      for(let i=0;i<60;i++){
        if(messages.some(m=>m.recipient.includes(address)&&m.body.includes(subject)))return;
        await sleep(250);
      }
      throw Error("Security notice not delivered");
    }
  };
}
function totp(encoded) {
  const alphabet="ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits=0,value=0;const bytes=[];
  for(const char of encoded){value=(value<<5)|alphabet.indexOf(char);bits+=5;if(bits>=8){bits-=8;bytes.push((value>>bits)&255);}}
  const step=Math.floor(Date.now()/30000);
  const buffer=Buffer.alloc(8);buffer.writeBigUInt64BE(BigInt(step));
  const digest=createHmac("sha1",Buffer.from(bytes)).update(buffer).digest();
  return String((digest.readUInt32BE(digest[19]&15)&0x7fffffff)%1000000).padStart(6,"0");
}

export async function testIdentity({port,mail,connect,restart,provisionStaff}) {
  const base=`http://127.0.0.1:${port}`;
  const password="fixture-password-A!";
  const changed="fixture-password-B!";
  async function req(path,method="GET",body,cookie,expect=200,origin=base){
    const headers={origin,...((method==="POST"||method==="PATCH")?{"content-type":"application/json"}:{}),...(cookie?{cookie}:{})};
    const r=await fetch(base+"/api/v1/"+path,{method,headers,...((method==="POST"||method==="PATCH")?{body:JSON.stringify(body??{})}:{}),signal:AbortSignal.timeout(20000)});
    if(Array.isArray(expect))assert.ok(expect.includes(r.status),`${method} ${path}: ${r.status} expected ${expect}`);else assert.equal(r.status,expect,`${method} ${path}: ${r.status} expected ${expect}`);
    assert.match(r.headers.get("cache-control"),/no-store/);
    const set=r.headers.get("set-cookie");
    if(set){assert.match(set,/Secure/);assert.match(set,/HttpOnly/);assert.match(set,/SameSite=Strict/);assert.match(set,/Path=\//);}
    return { status:r.status,data:r.status===204?null:await r.json(),cookie:set?.split(";")[0] };
  }
  const register={email:"alice@example.test",handle:"alice",display_name:"Alice",password};
  await req("accounts","POST",register,undefined,403,"http://evil.test");
  await req("accounts","POST",register,undefined,202);
  await req("sessions","POST",{identity:"alice",password},undefined,401);
  const original=await mail.code(register.email,"Verify your address");
  let admin=await connect();
  assert.equal((await admin.query("SELECT password_hash FROM convs.accounts WHERE handle='alice'")).rows[0].password_hash.startsWith("$argon2id$"),true);
  await admin.query("UPDATE convs.auth_proofs SET expires_at=now()-interval '1 second' WHERE purpose='verify'");
  await admin.end();
  await req("verifications","POST",{token:original},undefined,422);
  const after=mail.messages.length;
  await req("verifications/resend","POST",{email:register.email},undefined,202);
  const token=await mail.code(register.email,"Verify your address",after);
  await req("verifications","POST",{token},undefined,204);
  await req("verifications","POST",{token},undefined,422);
  const one=await req("sessions","POST",{identity:"alice",password},undefined,204);
  const two=await req("sessions","POST",{identity:register.email,password},undefined,204);
  const a=one.cookie,b=two.cookie;
  assert.notEqual(a,b);
  const current=(await req("viewer","GET",undefined,a)).data;
  assert.equal(current.kind,"member");
  const sessions=(await req("sessions","GET",undefined,a)).data.sessions;
  assert.equal(sessions.length,2);
  assert.equal(sessions.filter(s=>s.current).length,1);
  const invite=(await req("invitations","POST",{},a,201)).data;
  const revoked=(await req("invitations","POST",{},a,201)).data;
  await req("invitations/"+revoked.id,"DELETE",undefined,a,204);
  await restart("invite-only");
  await req("accounts","POST",{email:"bad@example.test",handle:"bad",display_name:"Bad",password},undefined,403);
  const make=(h)=>({email:h+"@example.test",handle:h,display_name:h,password,invitation:invite.token});
  const attempts=await Promise.all(["bob","carol"].map(h=>fetch(base+"/api/v1/accounts",{method:"POST",headers:{origin:base,"content-type":"application/json"},body:JSON.stringify(make(h)),signal:AbortSignal.timeout(30000)})));
  assert.deepEqual(attempts.map(r=>r.status).sort(),[202,403]);
  const winner=attempts[0].status===202?"bob":"carol";
  const code=await mail.code(winner+"@example.test","Verify your address");
  await req("verifications","POST",{token:code},undefined,204);
  const other=(await req("sessions","POST",{identity:winner,password},undefined,204)).cookie;
  await testPhotos({req,base,a,other,winner,connect});
  await testProfiles({req,a,other,winner,connect,password});
  await testConnections({req,a,other,winner,connect,password});
  await testModeration({req,a,other,connect,password,totp,provisionStaff});
  await req("sessions/"+current.scope,"DELETE",undefined,other,404);
  await req("sessions/"+sessions.find(s=>!s.current).id,"DELETE",undefined,a,204);
  await req("viewer","GET",undefined,b,401);
  await restart("closed");
  await req("accounts","POST",make("david"),undefined,403);
  const known=await req("recovery","POST",{email:register.email},undefined,202);
  const unknown=await req("recovery","POST",{email:"nobody@example.test"},undefined,202);
  assert.deepEqual(known.data,unknown.data);
  const reset=await mail.code(register.email,"Reset your password");
  await req("recovery/complete","POST",{token:reset,password:changed},undefined,204);
  await req("recovery/complete","POST",{token:reset,password},undefined,422);
  await req("viewer","GET",undefined,a,401);
  await mail.notice(register.email,"Your password was reset");
  let session=(await req("sessions","POST",{identity:"alice",password:changed},undefined,204)).cookie;
  const seed=(await req("factors/enrollment","POST",{},session)).data.secret;
  const enrollCode=totp(seed);
  const enabled=await req("factors/confirm","POST",{code:enrollCode},session);
  const recovery=enabled.data.recovery_codes;
  assert.equal(recovery.length,10);
  await req("viewer","GET",undefined,session,401);
  session=enabled.cookie;
  const challenge=(await req("sessions","POST",{identity:"alice",password:changed})).data;
  assert.equal(challenge.status,"factor_required");
  await req("sessions/factor","POST",{token:challenge.token,code:enrollCode},undefined,401);
  const factorSession=(await req("sessions/factor","POST",{token:challenge.token,code:recovery[0]},undefined,204)).cookie;
  await req("sessions/factor","POST",{token:challenge.token,code:recovery[1]},undefined,401);
  const challenge2=(await req("sessions","POST",{identity:"alice",password:changed})).data;
  await req("sessions/factor","POST",{token:challenge2.token,code:recovery[0]},undefined,401);
  admin=await connect();
  await admin.query("UPDATE convs.accounts SET privileged=true WHERE handle=$1",[winner]);
  await admin.query("UPDATE convs.sessions SET authenticated_at=now()-interval '11 minutes' WHERE id=$1",[(await req("viewer","GET",undefined,factorSession)).data.scope]);
  await admin.end();
  await req("sessions","POST",{identity:winner,password},undefined,401);
  await req("credentials/email","POST",{email:"changed@example.test"},factorSession,401);
  const renewed=(await req("sessions/reauth","POST",{password:changed,factor:recovery[1]},factorSession,204)).cookie;
  await req("viewer","GET",undefined,factorSession,401);
  await req("credentials/email","POST",{email:"changed@example.test"},renewed,202);
  await req("credentials/email/confirm","POST",{token:"12".repeat(32)},renewed,422);
  const emailToken=await mail.code("changed@example.test","Confirm your new address");
  const newSession=(await req("credentials/email/confirm","POST",{token:emailToken},renewed,204)).cookie;
  await req("viewer","GET",undefined,renewed,401);
  await mail.notice(register.email,"Your sign-in address was changed");
  assert.equal((await req("security","GET",undefined,newSession)).data.email,"changed@example.test");
  await req("sessions/logout-all","POST",{},newSession,204);
  await req("viewer","GET",undefined,newSession,401);
  await req("viewer","GET",undefined,session,401);
  const runtime=await connect("convs_runtime"),worker=await connect("convs_worker");
  await assert.rejects(runtime.query("UPDATE convs.accounts SET privileged=true"),/permission denied/);
  await assert.rejects(runtime.query("SELECT payload FROM convs.auth_mail"),/permission denied/);
  await assert.rejects(worker.query("SELECT password_hash FROM convs.accounts"),/permission denied/);
  await runtime.end();await worker.end();
  console.log("PASS: registration, verification expiry and replay, invitation race, session ownership/revocation, generic recovery, factor enrolment/replay/recovery, privileged denial, recent authentication, address change, mail delivery and role isolation");
}
