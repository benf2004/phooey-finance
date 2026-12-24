import { describe, expect, it } from "vitest";
import { app, gatewayFixture } from "./fixtures/hosted";
import { issueSession, pkceChallenge } from "../apps/account/src/control";
import { handle as budgetHandle } from "../apps/budget/src/worker";
import type { Env as BudgetEnv } from "../apps/budget/src/server/access";
import { hash } from "../apps/finance/src/server/util";
const account = "https://account.phooey.foo", budget = "https://budget.phooey.foo", invoice = "https://invoicer.phooey.foo";
const session = (r:Response,n="session") => r.headers.getSetCookie().find(v=>v.startsWith("__Host-phooey_"+n+"="))?.split(";")[0] ?? "";
const next = (r:Response,origin=account)=> new URL(r.headers.get("Location")!,origin).href;
function mock() {
 const f=gatewayFixture("melody:"+app+"|owner");
 f.env.ACCOUNT_ORIGIN=account; f.env.BUDGET_ORIGIN=budget;f.env.INVOICER_ORIGIN=invoice;
 f.env.MELODY_CLIENT="phooey-finance";
 f.env.BUDGET={fetch:(req:Request)=>budgetHandle(req,{CONTROL:f.db, BUDGET_ORIGIN:budget, BUDGET_SECRET:"b".repeat(48),PORTAL:account} as unknown as BudgetEnv)} as unknown as Fetcher;
 let profile:unknown;
 const calls:string[]=[];
 f.env.MELODY={fetch:async(req:Request)=>{
  const path=new URL(req.url).pathname;calls.push(path);
  if(req.url==="https://finance-internal.invalid/account")return Response.json({sent:true,authId:"owner",email:"owner@example.test"});
  expect(new URL(req.url).origin).toBe(account);
  if(path==="/oauth2/v1/authorize"){
   const query=new URL(req.url).searchParams;
   expect(query.get("redirect_uri")).toBe(account+"/cloud/callback");
   return new Response(null,{status:302,headers:{Location:account+"/identity/v1/view/authorize?"+query}});
  }
  if(path==="/oauth2/v1/token") {
   expect(new URLSearchParams(await req.text()).get("redirect_uri")).toBe(account+"/cloud/callback");
   return Response.json({access_token:"synthetic"});
  }
  if(path==="/oauth2/v1/userinfo")return Response.json(profile);
  return new Response(null,{status:404});
 }} as unknown as Fetcher;
 return {...f,calls,setProfile:(p:unknown)=>{profile=p}};
}
describe("hosted account-domain authentication",()=>{
 it.each(["Google","Apple"])("allows the verified %s link to finish after the freshness window passes during provider interaction",async(provider)=>{
  const f=mock();try{
   const Cookie=(await issueSession(f.env,"owner",account)).split(";")[0];
   const old=await issueSession(f.env,"owner",app);
   f.db.raw.prepare("UPDATE sessions SET expires=expires-500 WHERE customer='owner'").run();
   const authorize=await f.request(account+"/cloud/security/link?provider="+provider.toLowerCase(),{method:"POST",headers:{Cookie,Origin:account,Accept:"text/html"}});
   expect(authorize.status).toBe(303);
   const state=new URL(next(authorize)).searchParams.get("state")!;
   expect(state).toMatch(new RegExp("^link-"+provider.toLowerCase()+"\\."));
   expect((await f.request(next(authorize),{headers:{Cookie:session(authorize,"login")+"; "+Cookie}})).status).toBe(302);
   f.setProfile({authId:"external",email:"another@example.test",emailVerified:true,socialAccountType:provider,socialAccountId:"synthetic-subject"});
   // Reauthentication was fresh when starting the provider link. User took time to select the provider account.
   f.db.raw.prepare("UPDATE sessions SET expires=expires-150 WHERE customer='owner'").run();
   const callback=await f.request(account+"/cloud/callback?"+new URLSearchParams({state,code:"synthetic"}),{headers:{Cookie:session(authorize,"login")+"; "+Cookie,Accept:"text/html"}});
   expect(callback.status).toBe(303);
   const proof=Cookie+"; "+session(callback,"review");
   const review=await f.request(next(callback),{headers:{Cookie:proof,Accept:"text/html"}});
   expect(review.status).toBe(200);
   const flow=/name="flow" value="([^"]+)"/.exec(await review.text())?.[1];
   expect(flow).toBeTruthy();
   const accepted=await f.request(next(callback),{method:"POST",headers:{Cookie:proof,Origin:account,Accept:"text/html"},body:new URLSearchParams({flow:flow!,decision:"link"})});
   expect(accepted.status).toBe(303);
   expect(session(accepted)).toMatch(/session=.+/);
   expect(f.db.raw.prepare("SELECT customer FROM login_identities WHERE subject=?").get((provider==="Google"?"https://accounts.google.com":"https://appleid.apple.com")+"|synthetic-subject")).toEqual({customer:"owner"});
   expect(f.db.raw.prepare("SELECT digest FROM sessions WHERE digest=?").get(await hash(old.split("=")[1].split(";")[0]))).toBeUndefined();
  }finally{f.db.raw.close();}
 });
 it("global signout revokes product sessions and rejects a pending invoice handoff",async()=>{
  const f=mock();try{
   const Cookie=(await issueSession(f.env,"owner",account)).split(";")[0];
   for(const origin of [app,budget,invoice])await issueSession(f.env,"owner",origin);
   f.db.raw.exec("INSERT INTO customers(id,email,subject) VALUES('unrelated','unrelated@example.test','unrelated-subject');");
   await issueSession(f.env,"unrelated",account);
   const start=await f.request(invoice+"/auth/login");
   const grant=await f.request(next(start),{headers:{Cookie}});
   expect(grant.status).toBe(303);
   const result=await f.request(account+"/cloud/logout",{method:"POST",headers:{Cookie,Origin:account,Accept:"text/html"}});
   expect(result.status).toBe(200);
   expect(await result.text()).toContain("Signed out everywhere");
   expect(result.headers.getSetCookie().some(v=>v.startsWith("__Host-phooey_session=;"))).toBe(true);
   expect(f.db.raw.prepare("SELECT COUNT(*) AS n FROM sessions WHERE customer='owner'").get()).toEqual({n:0});
   expect(f.db.raw.prepare("SELECT COUNT(*) AS n FROM sessions WHERE customer='unrelated'").get()).toEqual({n:1});
   expect((await f.request(next(grant),{headers:{Cookie:session(start,"invoice_enter")}})).status).toBeGreaterThanOrEqual(400);
  }finally{f.db.raw.close();}
 });
});

describe("browser and API sign-out",()=>{
 it("rejects handoffs prepared in all products and refuses forged cross-origin sign-out",async()=>{
  const f=mock();try{
   const Cookie=(await issueSession(f.env,"owner",account)).split(";")[0];
   const active: {origin:string;cookie:string;route:string}[]=[];
   for(const [origin,route] of [[app,"/api/session"],[invoice,"/auth/session"],[budget,"/api/session"]] as const){
    active.push({origin,cookie:(await issueSession(f.env,"owner",origin)).split(";")[0],route});
   }
   const pending=[];
   for(const origin of [budget,invoice]){
    const start=await f.request(origin+"/auth/login");
    const entry=await f.request(next(start),{headers:{Cookie}});
    pending.push({url:next(entry),cookie:session(start,origin===budget?"budget_enter":"invoice_enter")});
   }
   const financeStart=await f.request(app+"/dashboard");
   const financeGrant=await f.request(next(financeStart),{headers:{Cookie}});
   pending.push({url:next(financeGrant),cookie:session(financeStart,"finance_enter")});
   const invalid=await f.request(account+"/cloud/logout",{method:"POST",headers:{Cookie,Origin:invoice,Accept:"text/html"}});
   expect(invalid.status).toBe(403);
   expect(f.db.raw.prepare("SELECT COUNT(*) AS n FROM sessions WHERE customer='owner'").get()).toEqual({n:4});
   const valid=await f.request(account+"/cloud/logout",{method:"POST",headers:{Cookie,Origin:account,Accept:"text/html"}});
   expect(valid.status).toBe(200);
   for(const item of pending)expect((await f.request(item.url,{headers:{Cookie:item.cookie}})).status).toBeGreaterThanOrEqual(400);
   for(const item of active)expect((await f.request(item.origin+item.route,{headers:{Cookie:item.cookie}})).status).toBe(401);
   expect((await f.request(account+"/cloud/account",{headers:{Cookie}})).status).toBe(303);
  }finally{f.db.raw.close();}
 });
 it("revokes native Finance tokens and legacy workspace tickets already issued before logout",async()=>{
  const f=mock();try{
   const Cookie=(await issueSession(f.env,"owner",account)).split(";")[0];
   const verifier="q".repeat(43), state="s".repeat(43);
   const browser=await f.request(account+"/cloud/mobile/start?challenge="+await pkceChallenge(verifier)+"&state="+state);
   const authorization=await f.request(account+"/cloud/mobile/authorize",{method:"POST",headers:{Cookie:Cookie+"; "+session(browser,"mobile"),Origin:account}});
   const code=new URL(authorization.headers.get("location")!).searchParams.get("code")!;
   const exchange=await f.request(account+"/cloud/mobile/exchange",{method:"POST",headers:{Origin:account,"Content-Type":"application/json"},body:JSON.stringify({code,verifier})});
   expect(exchange.status).toBe(200);
   const grant=await exchange.json() as {origin:string;ticket:string};
   const legacy=await f.request(account+"/cloud/authorize-workspace?slot=one&nonce="+"L".repeat(43),{headers:{Cookie}});
   expect(legacy.status).toBe(303);
   await f.request(account+"/cloud/logout",{method:"POST",headers:{Cookie,Origin:account}});
   const accept=await f.request(grant.origin+"/cloud/mobile/accept",{method:"POST",headers:{Origin:grant.origin,"Content-Type":"application/json"},body:JSON.stringify({ticket:grant.ticket})});
   expect(accept.status).toBeGreaterThanOrEqual(400);
   f.env.CANONICAL_APP="false"; // Exercise the legacy workspace route, not its canonical entry redirect.
   expect((await f.request(next(legacy),{headers:{Cookie:"__Host-phooey_enter="+"L".repeat(43)}})).status).toBeGreaterThanOrEqual(400);
   expect(f.db.raw.prepare("SELECT COUNT(*) AS n FROM sessions WHERE customer='owner'").get()).toEqual({n:0});
  }finally{f.db.raw.close();}
 });
 it("cannot create a session with a handoff consumed just before global sign-out",async()=>{
  const { issueHandoffSession } = await import("../apps/account/src/control");
  const f=mock();try{
   const Cookie=(await issueSession(f.env,"owner",account)).split(";")[0];
   const grant={customer:"owner",session:await hash(Cookie.split("=")[1])};
   expect(await issueHandoffSession(f.env,grant,invoice)).toMatch(/session=.+/);
   await f.request(account+"/cloud/logout",{method:"POST",headers:{Cookie,Origin:account}});
   await expect(issueHandoffSession(f.env,grant,invoice)).rejects.toThrow("Sign-in expired");
  }finally{f.db.raw.close();}
 });
 it.skipIf(!process.env.PHOOEY_AUTH_BROWSER).each(["Google","Apple"])("clicks the account's %s link form and confirms the verified provider on the account host",async(provider)=>{
  const { chromium } = await import("@playwright/test");
  const f=mock();const browser=await chromium.launch({headless:true,executablePath:process.env.PHOOEY_AUTH_BROWSER,args:["--no-sandbox"]});
  try{
   const Cookie=(await issueSession(f.env,"owner",account)).split(";")[0];
   const ctx=await browser.newContext({serviceWorkers:"block"});
   const [name,value]=Cookie.split("=");
   await ctx.addCookies([{name,value,url:account,secure:true,httpOnly:true,sameSite:"Lax"}]);
   const page=await ctx.newPage();page.setDefaultTimeout(7000);page.setDefaultNavigationTimeout(7000);
   const errors:string[]=[];
   page.on("console",m=>{if(m.type()==="error")errors.push(m.text())});
   f.setProfile({authId:"external",email:"another@example.test",emailVerified:true,socialAccountType:provider,socialAccountId:"browser-subject"});
   await page.route("**/*",async route=>{
    const u=new URL(route.request().url());
    if(u.origin!==account)return route.abort();
    if(u.pathname.startsWith("/business/"))return route.fulfill({body:"",contentType:u.pathname.endsWith(".css")?"text/css":"text/javascript"});
    // Provider UI is a stub; real application routes handle authorization
    // and callback. Neither SDK nor provider network is invoked.
    if(u.pathname==="/identity/v1/view/authorize"){
     const state=u.searchParams.get("state")!;
     expect(state.startsWith("link-"+provider.toLowerCase()+".")).toBe(true);
     return route.fulfill({contentType:"text/html",body:'<a href="/cloud/callback?'+new URLSearchParams({state,code:"synthetic-browser"})+'">Choose fictional account</a>'});
    }
    const response=await f.request(u.href,{method:route.request().method(),headers:await route.request().allHeaders(),body:route.request().postData()??undefined});
    const headers=Object.fromEntries(response.headers);
    delete headers["set-cookie"];
    // Route.fulfill cannot represent duplicate Set-Cookie headers. Apply
    // the actual server response cookies to the isolated browser context.
    for(const raw of response.headers.getSetCookie()){
     const [pair]=raw.split(";");
     const [n,v]=pair.split("=");
     const life=/Max-Age=(\d+)/.exec(raw)?.[1];
     if(life==="0"){await ctx.clearCookies({name:n});continue;}
     await ctx.addCookies([{name:n,value:v,url:account,secure:true,httpOnly:true,sameSite:"Lax",...(life?{expires:Date.now()/1000+Number(life)}:{})}]);
    }
    // Playwright only routes the first URL in a redirect chain. Present
    // the exact returned destination as a synthetic navigation link instead
    // so every request stays intercepted. The request-level tests above
    // exercise the original 303/302 responses and cookie binding.
    if(response.headers.has("location")){
     const destination=next(response);
     expect(new URL(destination).origin).toBe(account);
     return route.fulfill({contentType:"text/html",body:'<a href="'+destination.replace(/&/g,"&amp;").replace(/"/g,"&quot;")+'">Continue test handoff</a>'});
    }
    return route.fulfill({status:response.status,headers,body:Buffer.from(await response.arrayBuffer())});
   });
   await page.goto(account+"/cloud/account");
   await page.getByRole("button",{name:"Link "+provider,exact:true}).click();
   await page.getByRole("link",{name:"Continue test handoff"}).click();
   await page.getByRole("link",{name:"Continue test handoff"}).click();
   await page.getByRole("link",{name:"Choose fictional account"}).click();
   await page.getByRole("link",{name:"Continue test handoff"}).click();
   await page.getByRole("heading",{name:"Link account?",exact:true}).waitFor();
   expect(await page.locator("main").innerText()).toContain("another@example.test");
   await page.getByRole("button",{name:"Link account",exact:true}).click();
   await page.getByRole("link",{name:"Continue test handoff"}).click();
   await page.getByText(provider+" linked.",{exact:false}).waitFor();
   expect(f.db.raw.prepare("SELECT customer FROM login_identities WHERE subject=?").get((provider==="Google"?"https://accounts.google.com":"https://appleid.apple.com")+"|browser-subject")).toEqual({customer:"owner"});
   expect(errors.filter(v=>v.includes("Content Security Policy")||v.includes("Refused to"))).toEqual([]);
  }finally{await browser.close();f.db.raw.close();}
 });
 it.skipIf(!process.env.PHOOEY_AUTH_BROWSER)("clicks the real account form in Chromium and shows same-origin signout confirmation",async()=>{
  const { chromium } = await import("@playwright/test");
  const f=mock();const browser=await chromium.launch({headless:true,executablePath:process.env.PHOOEY_AUTH_BROWSER,args:["--no-sandbox"]});
  try{
   const Cookie=(await issueSession(f.env,"owner",account)).split(";")[0];
   const ctx=await browser.newContext({serviceWorkers:"block"});
   const [name,value]=Cookie.split("=");
   await ctx.addCookies([{name,value,url:account,secure:true,httpOnly:true,sameSite:"Lax"}]);
   const page=await ctx.newPage();page.setDefaultTimeout(7000);page.setDefaultNavigationTimeout(7000);
   const errors:string[]=[];
   page.on("pageerror",e=>errors.push(e.message));
   page.on("console",m=>{if(m.type()==="error")errors.push(m.text())});
   await page.route("**/*",async route=>{
    const u=new URL(route.request().url());
    if(u.origin!==account)return route.abort();
    if(u.pathname.startsWith("/business/"))return route.fulfill({body:"",contentType:u.pathname.endsWith(".css")?"text/css":"text/javascript"});
    const response=await f.request(u.href,{method:route.request().method(),headers:await route.request().allHeaders(),body:route.request().postData()??undefined});
    const headers=Object.fromEntries(response.headers);
    delete headers["set-cookie"];
    return route.fulfill({status:response.status,headers,body:Buffer.from(await response.arrayBuffer())});
   });
   await page.goto(account+"/cloud/account");
   await page.getByRole("button",{name:"Sign out everywhere"}).click();
   await page.getByRole("heading",{name:"Signed out everywhere",exact:true}).waitFor();
   expect(page.url()).toBe(account+"/cloud/logout");
   expect(f.db.raw.prepare("SELECT COUNT(*) AS n FROM sessions WHERE customer='owner'").get()).toEqual({n:0});
   expect(errors.filter(v=>v.includes("Content Security Policy")||v.includes("Refused to"))).toEqual([]);
  }finally{await browser.close();f.db.raw.close();}
 });
});
