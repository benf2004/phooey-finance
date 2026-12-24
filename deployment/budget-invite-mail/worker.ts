import { z } from "zod";

type Env = { RESEND_API_KEY?: string; RESEND_SENDER_ADDRESS?: string };
const destination = "https://budget-invite.internal.invalid/send";
const validation = "https://budget-invite.internal.invalid/validate";
const accountOrigin = "https://account.phooey.foo";
const email = z.email().max(254);
const inviteSubject = "Set up your Phooey Budget sign-in";
const changeSubject = "Verify your new Phooey Budget login";
const noticeSubject = "Your Phooey Budget sign-in changed";
const notice = "Your Budget sign-in email was changed. If this wasn’t you, contact support.";
const payload = z.union([
  z.object({ to: email, subject: z.literal(inviteSubject), url: z.string().max(400), expiresIn: z.literal(86400) }).strict(),
  z.object({ to: email, subject: z.literal(changeSubject), url: z.string().max(400), expiresIn: z.literal(1800) }).strict(),
  z.object({ to: email, subject: z.literal(noticeSubject), notice: z.literal(notice) }).strict(),
]);
const result=(ok:boolean,status:number,reason?:string)=>Response.json({ok,...(reason?{reason}:{})},{status,headers:{"Cache-Control":"no-store"}});
const escape=(s:string)=>s.replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]!));

export async function deliver(req:Request,env:Env,send:typeof fetch=fetch) {
  // This Worker must be bound privately, with workers_dev and preview_urls off.
  // Exact internal URL, method, message schema, and known portal action only.
  const dry=req.url===validation;
  if((req.url!==destination&&!dry)||req.method!=="POST"||!req.headers.get("Content-Type")?.startsWith("application/json"))return result(false,404,"request");
  if(!env.RESEND_API_KEY||!email.safeParse(env.RESEND_SENDER_ADDRESS).success)return result(false,503,"sender-configuration");
  const body=await req.text();
  if(body.length>2048)return result(false,413,"payload-length");
  let message:z.infer<typeof payload>;
  try{message=payload.parse(JSON.parse(body));}catch{return result(false,400,"payload");}
  let text:string,html:string;
  if("url" in message){
    let link:URL;
    try{link=new URL(message.url);}catch{return result(false,400,"link");}
    const expected=message.subject===inviteSubject?"/cloud/signup/budget-invite":"/cloud/signup/budget-email/accept";
    if(link.origin!==accountOrigin||link.pathname!==expected||link.username||link.password||link.hash||[...link.searchParams.keys()].length!==1||!/^[-_A-Za-z0-9]{43}$/.test(link.searchParams.get("token")||""))return result(false,400,"link");
    const explanation=message.subject===inviteSubject
      ?"You were invited to use a separate sign-in for Phooey Budget."
      :"Confirm the change to your Phooey Budget sign-in.";
    const expiry=message.expiresIn===86400?"24 hours":"30 minutes";
    text=explanation+"\n\n"+link.href+"\n\nThis link expires in "+expiry+". If you did not expect this message, ignore it.";
    html="<p>"+escape(explanation)+"</p><p><a href=\""+escape(link.href)+"\">"+(message.subject===inviteSubject?"Set up Budget":"Verify new sign-in")+"</a></p><p>This link expires in "+expiry+". If you did not expect this message, ignore it.</p>";
  }else{
    text=message.notice;html="<p>"+escape(message.notice)+"</p>";
  }
  // Private validation endpoint never calls the provider. Useful for a
  // configured preflight without sending any mail or exposing the payload.
  if(dry)return result(true,200);
  const bytes=new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(message.to+"\n"+message.subject+"\n"+text)));
  const idempotency=Array.from(bytes,b=>b.toString(16).padStart(2,"0")).join("");
  try{
    const response=await send("https://api.resend.com/emails",{method:"POST",redirect:"error",headers:{Authorization:"Bearer "+env.RESEND_API_KEY,"Content-Type":"application/json","Idempotency-Key":"phooey-budget/"+idempotency},body:JSON.stringify({from:"Phooey <"+env.RESEND_SENDER_ADDRESS+">",to:[message.to],subject:message.subject,text,html})});
    // Never log or return delivery body (which can contain external IDs),
    // recipient, invite token, or provider credentials.
    return response.ok?result(true,200):result(false,502);
  }catch{return result(false,502)}
}
export default {fetch:(req:Request,env:Env)=>deliver(req,env)};
