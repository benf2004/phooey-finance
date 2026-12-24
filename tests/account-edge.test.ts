import {describe,it,expect,vi} from "vitest";
import edge from "../deployment/account-edge/worker";
const origin="https://account.phooey.foo";
const ready=()=>new Response(null,{status:303,headers:{Location:"/cloud/start?next=%2Fcloud%2Faccount"}});
describe("account domain private edge",()=>{
 it("forwards only once the real suite confirms account-host readiness, preserving account cookie and origin",async()=>{
  const gateway={fetch:vi.fn(async(req:Request)=>req.url===origin+"/cloud/account"&&!req.headers.get("Cookie")?ready():new Response("account"))} as any;
  const r=await edge.fetch(new Request(origin+"/cloud/security",{headers:{Cookie:"__Host-phooey_session=fiction; __Host-phooey_lab=closed; __Host-phooey_root_verify=closed","X-Phooey-Root-Access":"old"}}),{GATEWAY:gateway});
  expect(await r.text()).toBe("account");
  const forwarded=gateway.fetch.mock.calls[1][0];expect(forwarded.url).toBe(origin+"/cloud/security");expect(forwarded.headers.get("Cookie")).toBe("__Host-phooey_session=fiction");expect(forwarded.headers.get("X-Phooey-Root-Access")).toBeNull();
 });
 it("never forwards private mutation against the earlier gateway, and falls back honestly on rollback",async()=>{
  const gateway={fetch:vi.fn(async()=>new Response("not supported",{status:404}))} as any;
  expect((await edge.fetch(new Request(origin+"/cloud/security/register/finish",{method:"POST",body:"fake"}),{GATEWAY:gateway})).status).toBe(503);
  expect(gateway.fetch).toHaveBeenCalledTimes(1);
  expect(await(await edge.fetch(new Request(origin+"/"),{GATEWAY:gateway})).text()).toContain("existing secure account");
 });
 it("retired private test routes are inaccessible",async()=>{
  const gateway={fetch:vi.fn()} as any;
  expect((await edge.fetch(new Request(origin+"/verify-root"),{GATEWAY:gateway})).status).toBe(404);
  expect((await edge.fetch(new Request(origin+"/_lab/enter"),{GATEWAY:gateway})).status).toBe(404);
  expect(gateway.fetch).not.toHaveBeenCalled();
 });
});
