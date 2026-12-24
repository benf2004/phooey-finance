import {describe,it,expect,vi} from "vitest";
import {deliver} from "../deployment/budget-invite-mail/worker";
const url="https://budget-invite.internal.invalid/send";
const env={RESEND_API_KEY:"fake-test-key",RESEND_SENDER_ADDRESS:"noreply@example.test"};
const token="A".repeat(43);
const invite={to:"fiction@example.test",subject:"Set up your Phooey Budget sign-in",expiresIn:86400,url:"https://account.phooey.foo/cloud/signup/budget-invite?token="+token};
const request=(body:unknown,where=url,method="POST")=>new Request(where,{method,headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
describe("private transactional Budget mail",()=>{
 it("delivers only the exact invitation to the verified address and portal link",async()=>{
  const send=vi.fn(async()=>new Response("not logged",{status:200})) as any;
  const result=await deliver(request(invite),env,send);
  expect(result.status).toBe(200);expect(await result.json()).toEqual({ok:true});
  const [destination,params]=send.mock.calls[0];expect(destination).toBe("https://api.resend.com/emails");expect(params.redirect).toBe("manual");
  const data=JSON.parse(params.body);expect(data.to).toEqual(["fiction@example.test"]);expect(data.text).toContain(invite.url);expect(data.html).toContain(invite.url);expect(data.from).toBe("Phooey <noreply@example.test>");
 });
 it("supports exact change proof and previous address notices without links",async()=>{
  const send=vi.fn(async()=>new Response(null,{status:200})) as any;
  const changed={...invite,subject:"Verify your new Phooey Budget login",expiresIn:1800,url:"https://account.phooey.foo/cloud/signup/budget-email/accept?token="+token};
  expect((await deliver(request(changed),env,send)).status).toBe(200);
  expect((await deliver(request({to:invite.to,subject:"Your Phooey Budget sign-in changed",notice:"Your Budget sign-in email was changed. If this wasn’t you, contact support."}),env,send)).status).toBe(200);
  expect(JSON.parse(send.mock.calls[1][1].body).html).not.toContain("<a");
 });
 it("rejects arbitrary paths/origins, query fields, extra fields, wrong expiry and hostile content before sending",async()=>{
  const send=vi.fn() as any;
  for(const body of [{...invite,url:invite.url.replace("account.phooey.foo","outside.example")},{...invite,url:invite.url+"&mail=x"},{...invite,url:invite.url+"#fragment"},{...invite,url:invite.url.replace("budget-invite","other")},{...invite,expiresIn:3},{...invite,html:"arbitrary"},{...invite,to:"victim@example.test\\nBcc: x@example.test"},{...invite,subject:"arbitrary"}]){
   expect((await deliver(request(body),env,send)).status).toBe(400);
  }
  expect((await deliver(request(invite,"https://account.phooey.foo/send"),env,send)).status).toBe(404);
  expect((await deliver(request(invite),{},send)).status).toBe(503);
  expect(send).not.toHaveBeenCalled();
 });
 it("normalizes provider failure without exposing response details",async()=>{
  const send=vi.fn(async()=>new Response("private provider detail",{status:422})) as any;
  const result=await deliver(request(invite),env,send);expect(result.status).toBe(502);expect(await result.json()).toEqual({ok:false,reason:"provider-http-422"});
 });
});

it("validates private delivery contract without sending, and supplies deterministic idempotency",async()=>{
 const send=vi.fn(async()=>new Response(null,{status:200})) as any;
 const validation=await deliver(request(invite,"https://budget-invite.internal.invalid/validate"),env,send);
 expect(validation.status).toBe(200);expect(send).not.toHaveBeenCalled();
 await deliver(request(invite),env,send);await deliver(request(invite),env,send);
 expect(send.mock.calls[0][1].headers["Idempotency-Key"]).toMatch(/^phooey-budget\/[0-9a-f]{64}$/);
 expect(send.mock.calls[0][1].headers["Idempotency-Key"]).toBe(send.mock.calls[1][1].headers["Idempotency-Key"]);
});

it("checks the restricted provider connection without sending or reading provider data",async()=>{
 const send=vi.fn(async()=>new Response("never exposed",{status:401})) as any;
 const result=await deliver(new Request("https://budget-invite.internal.invalid/connectivity"),env,send);
 expect(await result.json()).toEqual({ok:true,providerStatus:401});
 expect(send.mock.calls[0][0]).toBe("https://api.resend.com/domains");
 expect(send.mock.calls[0][1].method).toBe("GET");
});
