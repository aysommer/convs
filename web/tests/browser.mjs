import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { resolve, extname, sep } from "node:path";
import { chromium } from "playwright";

const dist = resolve("dist");
const anonymous = { kind: "anonymous" };
const accountA = {
  kind: "member",
  account: "11111111-1111-4111-8111-111111111111",
  scope: "33333333-3333-4333-8333-333333333333",
  policy_revision: 1,
};
const accountB = {
  kind: "member",
  account: "22222222-2222-4222-8222-222222222222",
  scope: "44444444-4444-4444-8444-444444444444",
  policy_revision: 1,
};
let viewer = anonymous;
let unavailable = false;
let healthStatus = 200;
let failProfileSave=false;
let failSettingsSave=false;
const socialPerson={id:accountB.account,handle:"other_fixture",display_name:"Other Fixture"};
const listId="55555555-5555-4555-8555-555555555555";
let listItems=[], listMembers=[], relationship={relationship:"incoming",following:false,muted:false,blocked:false};
let failConnectionSave=false;

const settings=new Map([accountA,accountB].map(x=>[x.account,{revision:1,preferences:{theme:"light",message_alerts:true,social_alerts:true}}]));
let sample={id:accountA.account,handle:"fixture",display_name:"Profile Fixture",revision:1,fields:{status:"Testing profiles",biography:"Private biography",city:"Example City",birthday:"",education:"",work:"",interests:"",contacts:"Private contact"},privacy:{guest_visible:false,directory_visible:false,audiences:{display_name:"members",status:"members"},interactions:{}}};
function project(p,role){
  if(role==="guest"&&!p.privacy.guest_visible)return null;
  const visible=(k)=>p.privacy.audiences[k]==="public"||role!=="guest"&&p.privacy.audiences[k]==="members"||role==="friend"&&p.privacy.audiences[k]==="friends";
  return {id:p.id,handle:p.handle,fields:Object.fromEntries(Object.entries({display_name:p.display_name,...p.fields}).filter(([k,v])=>v&&visible(k)))};
}
async function jsonBody(req){let input="";for await(const chunk of req)input+=chunk;return JSON.parse(input);}
function send(res,status,value){res.writeHead(status,{"Content-Type":"application/json"});res.end(JSON.stringify(value));}
const types = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".woff2": "font/woff2",
};
const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  );
  res.setHeader("X-Content-Type-Options", "nosniff");
  if (url.pathname === "/api/v1/registration") {
    res.writeHead(200, {"Content-Type":"application/json"});
    res.end('{"mode":"open"}');
    return;
  }
  if (req.method === "POST" && url.pathname === "/api/v1/accounts") {
    let body=""; for await (const chunk of req) body+=chunk;
    const value=JSON.parse(body);
    assert.equal(value.handle,"fixture");
    assert.equal(value.email,"fixture@example.test");
    res.writeHead(202, {"Content-Type":"application/json"});
    res.end('{"status":"accepted"}');return;
  }
  if (url.pathname === "/api/v1/viewer") {
    res.writeHead(unavailable ? 401 : 200, {
      "Content-Type": "application/json",
    });
    res.end(
      JSON.stringify(
        unavailable ? { code: "authentication_required" } : viewer,
      ),
    );
    return;
  }
  if (url.pathname === "/api/v1/health/ready") {
    res.writeHead(healthStatus, { "Content-Type": "application/json" });
    res.end(
      healthStatus === 200
        ? '{"status":"ok"}'
        : '{"code":"temporarily_unavailable"}',
    );
    return;
  }
  if(url.pathname==="/api/v1/me/connections"){
    if(viewer.kind!=="member")return send(res,401,{code:"authentication_required"});
    const kind=url.searchParams.get("kind"),q=url.searchParams.get("q")??"";
    const personMatches=(socialPerson.display_name+" "+socialPerson.handle).toLowerCase().includes(q.toLowerCase());
    const visible=kind==="incoming"&&relationship.relationship==="incoming"||kind==="friends"&&relationship.relationship==="friends"||kind==="blocked"&&relationship.blocked;
    return send(res,200,{items:visible&&personMatches?[relationship.blocked?{...socialPerson,display_name:null}:socialPerson]:[],next_offset:null});
  }
  if(url.pathname==="/api/v1/me/connections/"+socialPerson.id){
    if(req.method==="GET")return send(res,200,relationship);
    const input=await jsonBody(req);
    if(failConnectionSave)return send(res,503,{code:"temporarily_unavailable"});
    if(input.action==="accept")relationship={...relationship,relationship:"friends"};
    if(input.action==="remove")relationship={...relationship,relationship:"none"};
    if(input.action==="unblock")relationship={relationship:"none",following:false,muted:false,blocked:false};
    return send(res,200,relationship);
  }
  if(url.pathname==="/api/v1/me/friend-lists"){
    if(req.method==="POST"){const input=await jsonBody(req);listItems=[{id:listId,name:input.name}];}
    return send(res,200,{items:listItems});
  }
  if(url.pathname==="/api/v1/me/friend-lists/"+listId+"/members")return send(res,200,{items:listMembers,next_offset:null});
  if(url.pathname==="/api/v1/me/friend-lists/"+listId){
    const input=await jsonBody(req);
    if(input.action==="add")listMembers=[socialPerson];
    if(input.action==="delete"){listItems=[];listMembers=[];}
    return send(res,200,{items:listItems});
  }
  if(url.pathname==="/api/v1/me/settings"){
    if(viewer.kind!=="member")return send(res,401,{code:"authentication_required"});
    const current=settings.get(viewer.account);
    if(req.method==="GET")return send(res,200,current);
    const input=await jsonBody(req);
    if(failSettingsSave)return send(res,503,{code:"temporarily_unavailable"});
    if(input.revision!==current.revision)return send(res,409,{code:"conflict"});
    const next={revision:current.revision+1,preferences:input.preferences};
    settings.set(viewer.account,next);return send(res,200,next);
  }
  if(url.pathname==="/api/v1/me/profile"||url.pathname==="/api/v1/me/privacy"){
    if(viewer.kind!=="member"||viewer.account!==accountA.account)return send(res,401,{code:"authentication_required"});
    if(req.method==="GET")return send(res,200,sample);
    const input=await jsonBody(req);
    if(failProfileSave)return send(res,503,{code:"temporarily_unavailable"});
    if(input.revision!==sample.revision)return send(res,409,{code:"conflict"});
    sample={...sample,...input,revision:sample.revision+1};return send(res,200,sample);
  }
  if(url.pathname==="/api/v1/me/privacy/preview"){
    const input=await jsonBody(req);
    return send(res,200,{current:project(sample,input.role),profile:project({...sample,privacy:input.privacy},input.role)});
  }
  if(url.pathname==="/api/v1/profiles/fixture"){
    const p=project(sample,viewer.kind==="member"?"member":"guest");
    return send(res,p?200:404,p??{code:"not_found"});
  }
  const path = resolve(dist, `.${url.pathname}`);
  if (!path.startsWith(dist + sep) && path !== dist) {
    res.writeHead(404);
    res.end();
    return;
  }
  try {
    const file = extname(path) ? path : resolve(dist, "index.html");
    const bytes = await readFile(file);
    res.writeHead(200, {
      "Content-Type": types[extname(file)] ?? "application/octet-stream",
    });
    res.end(bytes);
  } catch {
    if (!res.headersSent) res.writeHead(404);
    res.end();
  }
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const origin = `http://127.0.0.1:${server.address().port}`;
let browser;
const failures = [];
const makePage = async (width, height = 900, dpr = 1) => {
  const context = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: dpr,
    colorScheme: "light",
  });
  const page = await context.newPage();
  page.on("pageerror", (error) => failures.push(error.message));
  page.on("console", (message) => {
    if (
      message.type() === "error" &&
      /Content Security Policy|Refused to/.test(message.text())
    )
      failures.push(message.text());
  });
  return { context, page };
};
async function contained(page) {
  const overflow = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    client: document.documentElement.clientWidth,
  }));
  assert.ok(
    overflow.scroll <= overflow.client + 1,
    `horizontal overflow: ${JSON.stringify(overflow)}`,
  );
}
async function theme(page, value) {
  await page.waitForFunction(
    (expected) => document.documentElement.dataset.theme === expected,
    value,
  );
}
try {
  browser = await chromium.launch({
    headless: true,
    ...(process.env.CONVS_BROWSER_EXECUTABLE
      ? { executablePath: process.env.CONVS_BROWSER_EXECUTABLE }
      : {}),
    args: ["--disable-dev-shm-usage"],
  });
  // Pause one module at a time so even a warm local server exposes the fallback.
  const routes = [
    ["/", "overview", "overview", "summary", ".overview-summary", ".status-card", ".auth-tabs"],
    ["/appearance", "appearance", "appearance", "choices", ".choice-grid", ".choice-card", ".btn{"],
    ["/account", "account", "account", "tabs", ".auth-tabs", ".auth-tabs", ".auth-list"],
    ["/profile", "Edit", "profile", "field", ".profile-form .field", ".profile-fields", ".privacy-grid"],
    ["/privacy", "Privacy", "privacy", "tabs", ".profile-tabs", ".privacy-grid", ".profile-fields"],
    ["/friends", "Friends", "friends", "field", ".connection-search", ".connection-search", ".select{"],
    ["/settings", "settings", "settings", "link", ".settings-links > a", ".settings-links", ".account-card"],
    ["/profiles/fixture", "PublicProfile", "public-profile", "portrait", ".profile-heading", ".profile-heading", ".profile-form"],
  ];
  for (const [path, chunk, kind, block, selector, required, excluded] of routes) {
    viewer = ["/", "/appearance", "/account"].includes(path) ? anonymous : accountA;
    const {context, page} = await makePage(1137);
    const gate = Promise.withResolvers();
    try {
      const moduleUrl = new RegExp("/assets/" + chunk + "-[^/]+\\.js$");
      const requested = page.waitForRequest(moduleUrl);
      await page.route(moduleUrl, async route => {
        await gate.promise;
        await route.continue();
      });
      await page.goto(origin + path, { waitUntil: "commit" });
      await requested;
      const placeholder = page.locator('[data-loading="' + kind + '"] [data-block="' + block + '"]').first();
      await placeholder.waitFor();
      const before = await placeholder.boundingBox();
      gate.resolve();
      const component = page.locator(selector).first();
      await component.waitFor();
      await page.evaluate(() => document.fonts.ready);
      const after = await component.boundingBox();
      for (const axis of ["x","y","width","height"]) {
        assert.ok(Math.abs(before[axis] - after[axis]) <= 2,
          path + " " + axis + " " + JSON.stringify({before,after}));
      }
      const assets = await page.evaluate(() => Array.from(document.styleSheets,
        sheet => sheet.href).filter(Boolean));
      const css = (await Promise.all(assets.map(href =>
        readFile(resolve(dist, "." + new URL(href).pathname), "utf8")))).join("\n");
      assert.ok(css.includes(required), path + " missing " + required);
      assert.ok(!css.includes(excluded), path + " unexpectedly loaded " + excluded);
      assert.ok(!css.includes(".modal-box") && !css.includes(".media-preview"));
      if (path === "/") {
        assert.ok(Buffer.byteLength(css) < 40000);
        const sizes = await page.evaluate(() => performance.getEntriesByType("resource")
          .filter(entry => entry.name.endsWith(".css")).map(entry => entry.decodedBodySize));
        console.log("Overview CSS bytes", sizes.reduce((sum,size) => sum + size, 0));
      }
      await contained(page);
      console.log("PASS: deferred resources and placeholder geometry", path);
    } finally {
      gate.resolve();
      await context.close();
    }
  }
  viewer = anonymous;
  for (const width of [320, 390, 768, 1024, 1137, 1440]) {
    const { context, page } = await makePage(width);
    await page.goto(origin);
    await page.getByRole("heading", { name: "Overview" }).waitFor();
    await page.getByRole("heading", { name: "Ready", exact: true }).waitFor();
    await contained(page);
    await theme(page, "light");
    const layout = await page.evaluate(() => {
      const box = selector => document.querySelector(selector).getBoundingClientRect();
      const summary = box(".overview-summary");
      const links = box(".shortcuts");
      return {
        aligned: Math.abs(box(".page-search").left - summary.left) < 1,
        stacked: links.top >= box(".status-card").bottom,
        columns: [box(".navigation").left, summary.left, links.left],
        rows: [summary.top, box(".home .account-action").top, box(".status-card").top],
      };
    });
    if (width >= 768) assert.ok(layout.aligned);
    assert.equal(layout.stacked, width < 880);
    if (width === 1137) {
      const expected = [28, 199, 766, 72, 255, 319];
      [...layout.columns, ...layout.rows].forEach((value, i) => {
        assert.ok(Math.abs(value - expected[i]) <= 1, JSON.stringify(layout));
      });
    }
    const nav = page.getByRole("navigation", { name: "Main navigation" });
    assert.equal(await nav.getByRole("link").count(), 2);
    assert.equal(
      await nav
        .getByRole("link", { name: "Overview" })
        .getAttribute("aria-current"),
      "page",
    );
    await page.keyboard.press("Tab");
    assert.equal(
      await page.evaluate(() => document.activeElement?.textContent?.trim()),
      "Skip to content",
    );
    await page.keyboard.press("Enter");
    assert.equal(
      await page.evaluate(() => document.activeElement?.id),
      "main-content",
    );
    await nav.getByRole("link", { name: "Appearance" }).focus();
    await page.keyboard.press("Enter");
    await page.getByRole("heading", { name: "Appearance" }).waitFor();
    await page.waitForFunction(
      () => document.activeElement?.id === "main-content",
    );
    const dark = page.locator('input[value="dark"]');
    await dark.check();
    await theme(page, "dark");
    await contained(page);
    await page.reload();
    await dark.waitFor();
    await theme(page, "dark");
    assert.equal(await dark.isChecked(), true);
    await page.emulateMedia({ colorScheme: "light" });
    await theme(page, "dark");
    await page.locator('input[value="system"]').check();
    await theme(page, "light");
    await page.emulateMedia({ colorScheme: "dark" });
    await theme(page, "dark");
    await page.locator('input[value="light"]').check();
    await theme(page, "light");
    await contained(page);
    await page.goBack();
    await page.getByRole("heading", { name: "Overview" }).waitFor();
    await contained(page);
    assert.equal(
      await nav
        .getByRole("link", { name: "Overview" })
        .getAttribute("aria-current"),
      "page",
    );
    if (process.env.CONVS_BROWSER_SCREENSHOTS && width === 1440) {
      await page.screenshot({
        path: `${process.env.CONVS_BROWSER_SCREENSHOTS}/overview-light.png`,
        fullPage: true,
      });
      await nav.getByRole("link", { name: "Appearance" }).click();
      await page.locator('input[value="dark"]').check();
      await theme(page, "dark");
      await page.screenshot({
        path: `${process.env.CONVS_BROWSER_SCREENSHOTS}/appearance-dark.png`,
        fullPage: true,
      });
    }
    const search = page.getByRole("searchbox");
    await search.fill("privacy");
    await page.getByText("No matching pages").waitFor();
    await search.press("Escape");
    assert.equal(await search.inputValue(), "");
    await search.fill("account");
    await search.press("Enter");
    await page.waitForURL(origin + "/account");
    await page.getByRole("heading", { name: "Sign in", exact: true }).waitFor();
    await contained(page);
    assert.equal(await search.inputValue(), "");
    await context.close();
    const zoom = await makePage(Math.floor(width / 2), 450, 2);
    await zoom.page.goto(`${origin}/appearance`);
    await zoom.page.getByRole("heading", { name: "Appearance" }).waitFor();
    await contained(zoom.page);
    await zoom.page.locator('input[value="dark"]').check();
    await theme(zoom.page, "dark");
    await contained(zoom.page);
    await zoom.context.close();
    console.log(
      `PASS: ${width}px layout, keyboard, themes, persisted choice; 2x equivalent viewport`,
    );
  }
  const retry = await makePage(390);
  await retry.page.goto(origin);
  await retry.page
    .getByRole("heading", { name: "Ready", exact: true })
    .waitFor();
  healthStatus = 503;
  await retry.page.getByRole("button", { name: "Check again" }).click();
  await retry.page
    .getByRole("heading", { name: "Unavailable", exact: true })
    .waitFor();
  healthStatus = 200;
  await retry.page.getByRole("button", { name: "Check again" }).click();
  await retry.page
    .getByRole("heading", { name: "Ready", exact: true })
    .waitFor();
  await retry.context.close();
  console.log("PASS: unavailable state and successful retry");
  const initial = await makePage(390);
  await initial.context.addInitScript(() =>
    localStorage.setItem("convs.theme.guest", "dark"),
  );
  let resume;
  const held = new Promise((resolve) => {
    resume = resolve;
  });
  await initial.page.route(/\/assets\/index-[^/]+\.js$/, async (route) => {
    await held;
    await route.continue();
  });
  await initial.page.goto(origin, { waitUntil: "commit" });
  await theme(initial.page, "dark");
  resume();
  await initial.page.getByRole("heading", { name: "Overview" }).waitFor();
  await initial.context.close();
  console.log(
    "PASS: saved dark guest theme applies before the main script is released",
  );
  viewer = accountA;
  const { context, page } = await makePage(1024);
  await page.goto(`${origin}/appearance`);
  await page.getByRole("heading", { name: "Appearance" }).waitFor();
  await page.getByText("Signed in", { exact: true }).waitFor();
  await page.locator('input[value="dark"]').check();
  await theme(page, "dark");
  failSettingsSave=true;
  // A fast rejection may restore the old choice before the click resolves.
  await page.locator('input[value="light"]').click();
  await page.getByRole("alert").waitFor();
  await theme(page, "dark");
  assert.equal(await page.locator('input[value="dark"]').isChecked(),true);
  assert.equal(await page.locator('input[value="light"]').isChecked(),false);
  failSettingsSave=false;
  await page.getByRole("link", { name: "Overview" }).click();
  await page.getByRole("heading", { name: "Ready", exact: true }).waitFor();
  viewer = accountB;
  await page.getByRole("button", { name: "Check again" }).click();
  await page.getByText("Signed in", { exact: true }).waitFor();
  await theme(page, "light");
  assert.ok(
    !(await page.locator("body").innerText()).includes(accountA.account),
  );
  assert.equal(
    await page.evaluate(
      (key) => localStorage.getItem(`convs.theme.${key}`),
      accountA.account,
    ),
    "dark",
  );
  viewer = accountA;
  await page.getByRole("heading", { name: "Ready", exact: true }).waitFor();
  await page.getByRole("button", { name: "Check again" }).click();
  await theme(page, "dark");
  unavailable = true;
  await page.getByRole("heading", { name: "Ready", exact: true }).waitFor();
  await page.getByRole("button", { name: "Check again" }).click();
  await page
    .getByText("Session unavailable", { exact: true })
    .first()
    .waitFor();
  await theme(page, "light");
  assert.equal(await page.getByText("Signed in", { exact: true }).count(), 0);
  await page.goto(`${origin}/not-enabled`);
  await page.getByRole("heading", { name: "Page not available" }).waitFor();
  assert.equal(
    await page.getByRole("link", { name: "Go to overview" }).count(),
    1,
  );
  await context.close();
  console.log(
    "PASS: account theme isolation, invalid session clearing, disabled route state",
  );
  unavailable=false;
  viewer=anonymous;
  const authPage=await makePage(320);
  await authPage.page.goto(origin+"/account");
  await authPage.page.getByRole("heading",{name:"Sign in",exact:true}).waitFor();
  await authPage.page.getByRole("button",{name:"Create account",exact:true}).click();
  await authPage.page.getByLabel("Email address").fill("fixture@example.test");
  await authPage.page.getByLabel("Handle",{exact:true}).fill("fixture");
  await authPage.page.getByLabel("Display name").fill("Fixture");
  await authPage.page.getByLabel("Password",{exact:true}).fill("fixture-password-test");
  await authPage.page.getByRole("button",{name:"Create account",exact:true}).last().click();
  await authPage.page.getByRole("heading",{name:"Confirm your address"}).waitFor();
  assert.equal(new URL(authPage.page.url()).search,"");
  assert.equal(await authPage.page.locator('input[type="password"]').count(),0);
  await contained(authPage.page);
  await authPage.context.close();
  console.log("PASS: registration form, confirmation transition and narrow account screen");
  viewer=accountA;
  const editor=await makePage(390);
  await editor.page.goto(origin+"/profile");
  await editor.page.getByLabel("Display name").fill("Updated Fixture");
  failProfileSave=true;
  await editor.page.getByRole("button",{name:"Save changes"}).click();
  await editor.page.getByRole("alert").waitFor();
  assert.equal(await editor.page.getByText("Changes saved.",{exact:true}).count(),0);
  failProfileSave=false;
  await editor.page.getByRole("button",{name:"Save changes"}).click();
  await editor.page.getByText("Changes saved.",{exact:true}).waitFor();
  assert.equal(sample.display_name,"Updated Fixture");
  sample={...sample,display_name:"Concurrent name",revision:sample.revision+1};
  await editor.page.getByLabel("Display name").fill("Unsaved draft");
  await editor.page.getByRole("button",{name:"Save changes"}).click();
  await editor.page.getByRole("heading",{name:"A newer version was saved"}).waitFor();
  await editor.page.getByText("Concurrent name",{exact:true}).waitFor();
  await editor.page.getByRole("button",{name:"Discard draft and load current version"}).click();
  assert.equal(await editor.page.getByLabel("Display name").inputValue(),"Concurrent name");
  await contained(editor.page);
  await editor.page.getByRole("link",{name:"Privacy",exact:true}).click();
  await editor.page.getByLabel("Allow guests to open my profile").check();
  await editor.page.getByLabel("Name",{exact:true}).selectOption("public");
  await editor.page.getByLabel("City",{exact:true}).selectOption("public");
  await editor.page.getByRole("button",{name:"Compare visibility"}).click();
  await editor.page.getByRole("heading",{name:"With your changes"}).waitFor();
  assert.equal(sample.privacy.guest_visible,false);
  await editor.page.getByRole("button",{name:"Save changes"}).click();
  await editor.page.getByText("Changes saved.",{exact:true}).waitFor();
  await contained(editor.page);
  if(process.env.CONVS_BROWSER_SCREENSHOTS)await editor.page.screenshot({path:process.env.CONVS_BROWSER_SCREENSHOTS+"/privacy-dark.png",fullPage:true});
  await editor.context.close();
  viewer=anonymous;
  const publicPage=await makePage(1024);
  await publicPage.page.goto(origin+"/profiles/fixture");
  await publicPage.page.getByRole("heading",{name:"Concurrent name"}).waitFor();
  assert.equal(await publicPage.page.getByText("Private contact",{exact:true}).count(),0);
  assert.equal(await publicPage.page.getByText("Contacts",{exact:true}).count(),0);
  assert.equal(await publicPage.page.getByText("Private biography",{exact:true}).count(),0);
  await publicPage.page.getByText("Example City",{exact:true}).waitFor();
  await contained(publicPage.page);
  if(process.env.CONVS_BROWSER_SCREENSHOTS)await publicPage.page.screenshot({path:process.env.CONVS_BROWSER_SCREENSHOTS+"/profile-light.png",fullPage:true});
  await publicPage.context.close();
  viewer=accountA;
  const prefs=await makePage(390);
  await prefs.page.goto(origin+"/settings");
  await prefs.page.getByLabel("Message alerts").uncheck();
  await prefs.page.getByRole("button",{name:"Save preferences"}).click();
  await prefs.page.getByText("Preferences saved.",{exact:true}).waitFor();
  assert.equal(settings.get(accountA.account).preferences.message_alerts,false);
  await contained(prefs.page);
  await prefs.context.close();
  console.log("PASS: profile edit failure and save, stale draft comparison, unsaved privacy preview, omitted hidden fields and persisted alerts");
  const social=await makePage(390);
  await social.page.goto(origin+"/friends");
  await social.page.getByRole("button",{name:"Incoming requests",exact:true}).click();
  await social.page.getByText("Other Fixture",{exact:true}).waitFor();
  failConnectionSave=true;
  await social.page.getByRole("button",{name:"Accept",exact:true}).click();
  await social.page.getByRole("alert").waitFor();
  assert.equal(relationship.relationship,"incoming");
  failConnectionSave=false;
  await social.page.getByRole("button",{name:"Accept",exact:true}).click();
  await social.page.getByText("Connection updated.",{exact:true}).waitFor();
  await social.page.getByRole("button",{name:"Friends",exact:true}).click();
  await social.page.getByText("Other Fixture",{exact:true}).waitFor();
  await contained(social.page);
  await social.page.getByRole("button",{name:"Friend lists",exact:true}).click();
  await social.page.getByLabel("New list name").fill("Close friends");
  await social.page.getByRole("button",{name:"Create list"}).click();
  await social.page.getByLabel("Friend",{exact:true}).selectOption(socialPerson.id);
  await social.page.getByRole("button",{name:"Add friend",exact:true}).click();
  await social.page.getByRole("button",{name:"Remove from list"}).waitFor();
  await contained(social.page);
  if(process.env.CONVS_BROWSER_SCREENSHOTS)await social.page.screenshot({path:process.env.CONVS_BROWSER_SCREENSHOTS+"/friend-lists.png",fullPage:true});
  await social.page.goto(origin+"/privacy");
  await social.page.getByLabel("About",{exact:true}).selectOption("list:"+listId);
  await social.page.getByRole("button",{name:"Save changes"}).click();
  await social.page.getByText("Changes saved.",{exact:true}).waitFor();
  assert.equal(sample.privacy.list_rules["field:biography"],listId);
  assert.equal(sample.privacy.audiences.biography,"private");
  await social.page.goto(origin+"/friends");
  await social.page.getByRole("button",{name:"Friend lists",exact:true}).click();
  await social.page.getByRole("button",{name:"Delete list",exact:true}).click();
  await social.page.getByRole("heading",{name:"Delete this list?"}).waitFor();
  await social.page.getByRole("button",{name:"Confirm deletion"}).click();
  await social.page.getByText("No lists created yet.",{exact:true}).waitFor();
  await contained(social.page);
  await social.context.close();
  console.log("PASS: connection error and acceptance, friend list creation and membership, privacy list selection, confirmed list deletion");
  assert.deepEqual(failures, []);
} finally {
  await browser?.close();
  await new Promise((resolve) => server.close(resolve));
}
