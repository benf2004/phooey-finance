// account.phooey.foo already belongs to this dedicated edge Worker. Preserve
// its custom-domain/DNS ownership and forward the canonical origin through
// the private suite binding only when the actual gateway confirms readiness.
// Rolling back the suite gateway restores the honest transition page.
const origin="https://account.phooey.foo";
const legacy="https://finance.phooey.foo/cloud/account";
const headers={"Cache-Control":"no-store","Referrer-Policy":"no-referrer","X-Content-Type-Options":"nosniff","X-Robots-Tag":"noindex, nofollow"};
const fallback=()=>new Response('<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Phooey Account</title><main style="max-width:420px;margin:12vh auto;padding:24px;font:16px system-ui"><h1>Your Phooey account</h1><p>Account settings are temporarily available from the existing secure account page. Your account and financial records are unchanged.</p><a href="'+legacy+'">Open current account</a></main></html>',{headers:{...headers,"Content-Type":"text/html;charset=utf-8","Content-Security-Policy":"default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'"}});
export default {async fetch(req:Request,env:{GATEWAY:Fetcher}){
 const u=new URL(req.url);
 if(u.origin!==origin)return new Response("Not found",{status:404,headers});
 if(u.pathname.startsWith("/_lab/")||u.pathname==="/verify-root")return new Response("Not found",{status:404,headers});
 // A non-mutating, cookieless probe distinguishes the new account gateway
 // from the prior Finance-only revision, including rollback.
 let ready=false;
 try{
  const probe=await env.GATEWAY.fetch(new Request(origin+"/cloud/account",{redirect:"manual"}));
  const destination=probe.headers.get("location");
  if(destination&&probe.status===303){
   const target=new URL(destination,origin);
   ready=target.origin===origin&&target.pathname==="/cloud/start"&&target.searchParams.get("next")==="/cloud/account";
  }
 }catch{}
 if(u.pathname==="/healthz")return Response.json({mode:ready?"account":"transition"},{status:ready?200:503,headers});
 if(!ready){
  if((req.method==="GET"||req.method==="HEAD")&&(u.pathname==="/"||u.pathname==="/cloud/account"||u.pathname==="/cloud/start"))return fallback();
  return new Response("Account portal temporarily unavailable",{status:503,headers});
 }
 const sanitized=new Headers(req.headers);
 sanitized.delete("X-Phooey-Lab-Access");sanitized.delete("X-Phooey-Root-Access");
 sanitized.set("Cookie",(req.headers.get("Cookie")||"").split(";").map(c=>c.trim()).filter(c=>!c.startsWith("__Host-phooey_lab=")&&!c.startsWith("__Host-phooey_root_verify=")).join("; "));
 return env.GATEWAY.fetch(new Request(req,{headers:sanitized,redirect:"manual"}));
}};
