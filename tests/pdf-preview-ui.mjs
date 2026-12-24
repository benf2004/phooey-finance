// Build first: npm run build. Uses local fixture only, production CSP, and
// real authenticated attachment endpoints. PHOOEY_HEADED_PDF=1 uses a separate
// headed Chromium profile; PHOOEY_WEBKIT_PDF=1 uses Playwright WebKit if installed.
import { chromium, webkit, expect } from "@playwright/test";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { hash } from "bcryptjs";
import { createServer } from "node:http";
import { readFile, readdir } from "node:fs/promises";
import { existsSync, statSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { resolve } from "node:path";
import { twoPagePDF, tinyPNG } from "./attachment-fixtures.ts";
const mf = new Miniflare(convertV4MiniflareOptions({
  modules:true,scriptPath:"dist/phooey_finance/index.js",
  compatibilityDate:"2026-11-12",compatibilityFlags:["nodejs_compat"],
  d1Databases:{DB:"pdf-preview-local"},r2Buckets:["FILES"],queueProducers:{JOBS:"jobs"},
  bindings:{ADMIN_USERNAME:"test-admin",ADMIN_PASSWORD_HASH:await hash("test-only pdf preview",4),ENCRYPTION_KEY:randomBytes(32).toString("base64")},
}));
const assetRoot=resolve(process.env.PHOOEY_TEST_ASSET_ROOT||"dist/client");
const staticHeaders=(await readFile(assetRoot+"/_headers","utf8")).split("\n").filter(line=>/^  [\w-]+:/.test(line)).map(line=>{const i=line.indexOf(":");return [line.slice(0,i).trim(),line.slice(i+1).trim()]});
const server=createServer(async(req,res)=>{
  try{
    if(req.url.startsWith("/api/")){
      const chunks=[];for await(const chunk of req)chunks.push(chunk);
      const body=Buffer.concat(chunks);
      const out=await mf.dispatchFetch("http://"+req.headers.host+req.url,{method:req.method,headers:req.headers,...(body.length?{body}:{})});
      res.writeHead(out.status,Object.fromEntries(out.headers));res.end(Buffer.from(await out.arrayBuffer()));return;
    }
    const path=new URL(req.url,"http://localhost").pathname;
    const requested=resolve(assetRoot,"."+path);
    if(!requested.startsWith(assetRoot+"/")&&requested!==assetRoot)throw Error("Invalid path");
    const asset=existsSync(requested)&&statSync(requested).isFile()?requested:resolve(assetRoot,"index.html");
    for(const [k,v] of staticHeaders)res.setHeader(k,v);
    res.setHeader("Content-Type",/\.m?js$/.test(asset)?"text/javascript":asset.endsWith(".css")?"text/css":asset.endsWith(".wasm")?"application/wasm":asset.endsWith(".html")?"text/html":asset.endsWith(".svg")?"image/svg+xml":asset.endsWith(".png")?"image/png":/\.jpe?g$/.test(asset)?"image/jpeg":asset.endsWith(".woff2")?"font/woff2":"application/octet-stream");
    res.end(await readFile(asset));
  }catch{res.writeHead(500).end("Local test server error")}
});
let browser;
try{
  const db=await mf.getD1Database("DB");
  for(const file of (await readdir("apps/finance/migrations")).sort())await db.exec((await readFile("apps/finance/migrations/"+file,"utf8")).replaceAll("\n"," "));
  await new Promise(done=>server.listen(0,"127.0.0.1",done));
  const url="http://127.0.0.1:"+server.address().port;
  const safari=process.env.PHOOEY_WEBKIT_PDF==="1";
  const systemChrome="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  browser=await(safari?webkit:chromium).launch({headless:process.env.PHOOEY_HEADED_PDF!=="1",...(!safari&&!existsSync(chromium.executablePath())?{executablePath:systemChrome}:{})});
  const page=await browser.newPage({viewport:{width:1280,height:900}});
  const csp=[],errors=[];
  page.on("console",m=>{if(/Content Security Policy/i.test(m.text())&&m.type()==="error")csp.push(m.text())});
  page.on("pageerror",e=>errors.push(e.message));
  await page.goto(url+"/transactions");
  await page.getByLabel("Username").fill("test-admin");
  await page.getByLabel("Password",{exact:true}).fill("test-only pdf preview");
  await page.getByRole("button",{name:"Sign in",exact:true}).click();
  await expect(page.getByRole("heading",{name:"Transactions",exact:true})).toBeVisible();
  const settings=async(label,check)=>{
    await page.goto(url+"/settings?tab=data");
    const panel=name=>page.locator(".panel").filter({has:page.getByRole("heading",{name,exact:true})});
    const importCard=panel("Import transactions"),storageCard=panel("Receipt & invoice storage"),exportCard=panel("Export & backup");
    await expect(importCard).toBeVisible();
    await expect(storageCard).toBeVisible();
    const measure=async()=>{const a=await importCard.boundingBox(),b=await storageCard.boundingBox(),c=await exportCard.boundingBox();return {gap:Math.round(b.y-a.y-a.height),sameColumn:Math.abs(a.x-b.x)<2,parallel:Math.abs(a.y-c.y)<2};};
    const desktop=await measure();console.log("settings desktop",label,desktop);
    if(check){expect(desktop.sameColumn).toBe(true);expect(desktop.parallel).toBe(true);expect(desktop.gap).toBeGreaterThanOrEqual(12);expect(desktop.gap).toBeLessThanOrEqual(24);await expect(page.getByText("About phooey! finance",{exact:true})).toHaveCount(0);await expect(page.getByRole("link",{name:"Source code",exact:true})).toHaveAttribute("href","/source.tar.gz");await expect(page.getByRole("link",{name:"License",exact:true})).toHaveAttribute("href","/LICENSE.txt")}
    await page.screenshot({path:`/tmp/phooey-finance-settings-${label}-desktop.png`,fullPage:true});
    await page.setViewportSize({width:390,height:844});
    await expect.poll(async()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    await page.screenshot({path:`/tmp/phooey-finance-settings-${label}-mobile.png`,fullPage:true});
    await page.setViewportSize({width:1280,height:900});
  };
  if(process.env.PHOOEY_SETTINGS_BASELINE==="1"){await settings("before",false);process.exitCode=0;}
  else{
    const account=await(await page.request.post(url+"/api/accounts",{headers:{Origin:url},data:{name:"Synthetic-only account"}})).json();
    const date=new Date().toISOString().slice(0,10);
    const t=await page.request.post(url+"/api/transactions",{headers:{Origin:url},data:{account_id:account.id,description:"Synthetic PDF preview transaction",amount:-1234,type:"expense",posted:date}});expect(t.status()).toBe(200);
    const tx=await t.json(),base=url+`/api/transactions/${tx.id}/attachments`;
    await page.reload();
    const row=page.getByRole("row").filter({has:page.getByRole("checkbox",{name:/Select Synthetic PDF preview transaction/})});
    await expect(row).toBeVisible();await row.getByRole("button",{name:/^Open .* details/}).click();
    const editor=page.locator("dialog.transaction-editor"),chooser=editor.getByLabel("Choose receipt or invoice files");
    const original=Buffer.from(twoPagePDF("Synthetic invoice")),other=Buffer.from(twoPagePDF("Different synthetic receipt"));
    await chooser.setInputFiles([{name:"first-synthetic.pdf",mimeType:"application/pdf",buffer:original},{name:"second-synthetic.pdf",mimeType:"application/pdf",buffer:other},{name:"tiny.png",mimeType:"image/png",buffer:Buffer.from(tinyPNG)}]);
    await expect(editor.getByTitle("Preview second-synthetic.pdf")).toBeVisible({timeout:20000});
    const list=await(await page.request.get(base)).json();expect(list).toHaveLength(3);
    const first=list.find(x=>x.filename==="first-synthetic.pdf");
    const raw=await page.request.get(base+"/"+first.id);expect(raw.headers()["content-type"]).toBe("application/pdf");expect(raw.headers()["content-disposition"]).toContain("inline");expect(await raw.body()).toEqual(original);
    const preview=page.locator("dialog.attachment-preview"),canvas=preview.locator("canvas");
    const fingerprint=async()=>canvas.evaluate(async el=>{const bytes=el.getContext("2d").getImageData(0,0,el.width,el.height).data;let ink=0;for(let i=0;i<bytes.length;i+=4)if(bytes[i]<120&&bytes[i+1]<120&&bytes[i+2]<120&&bytes[i+3]>0)ink++;const h=await crypto.subtle.digest("SHA-256",bytes.buffer);return {ink,hash:[...new Uint8Array(h)].join(".")};});
    const rendered=async(pageNo,heading)=>{await expect(canvas).toHaveAttribute("data-rendered-page",String(pageNo),{timeout:25000});await expect(canvas).toBeVisible();await expect(preview.getByText(heading,{exact:true})).toHaveCount(1);const mark=await fingerprint();expect(mark.ink).toBeGreaterThan(100);return mark.hash};
    await editor.getByTitle("Preview first-synthetic.pdf").click();
    const p1=await rendered(1,"Synthetic invoice - page 1 of 2");await page.screenshot({path:"/tmp/phooey-finance-pdf-page1.png"});
    await preview.getByRole("button",{name:"Next PDF page"}).click();
    const p2=await rendered(2,"Synthetic invoice - page 2 of 2");expect(p2).not.toBe(p1);await page.screenshot({path:"/tmp/phooey-finance-pdf-page2.png"});
    expect(await preview.locator("iframe").count()).toBe(0);
    const downloadEvent=page.waitForEvent("download");await preview.getByRole("link",{name:"Download",exact:true}).click();const download=await downloadEvent;expect(download.suggestedFilename()).toBe("first-synthetic.pdf");expect(await readFile(await download.path())).toEqual(original);
    // Open original separately; do not change the protected attachment route.
    const popupEvent=page.waitForEvent("popup");await preview.getByRole("link",{name:"Open in new tab",exact:true}).click();const popup=await popupEvent;await popup.waitForLoadState().catch(()=>{});const popupUrl=new URL(popup.url());expect(popupUrl.origin).toBe(url);expect(popupUrl.pathname).toBe("/transactions");expect(popupUrl.searchParams.get("previewAttachment")).toBe(first.id);expect(popupUrl.searchParams.get("transaction")).toBe(tx.id);await expect(popup.locator("canvas")).toHaveAttribute("data-rendered-page","1",{timeout:25000});await expect(popup.getByText("Synthetic invoice - page 1 of 2",{exact:true})).toHaveCount(1);await popup.screenshot({path:"/tmp/phooey-finance-pdf-original-new-tab.png"});await popup.close();
    await page.keyboard.press("Escape");
    await editor.getByTitle("Preview second-synthetic.pdf").click();
    const different=await rendered(1,"Different synthetic receipt - page 1 of 2");expect(different).not.toBe(p1);expect(different).not.toBe(p2);expect(await preview.getByText(/Synthetic invoice - page/).count()).toBe(0);await page.screenshot({path:"/tmp/phooey-finance-pdf-different-receipt.png"});
    await page.setViewportSize({width:390,height:844});await expect.poll(async()=>canvas.evaluate(el=>el.getBoundingClientRect().width)).toBeLessThanOrEqual(390);
    await preview.getByRole("button",{name:"Next PDF page"}).click();await rendered(2,"Different synthetic receipt - page 2 of 2");await page.screenshot({path:"/tmp/phooey-finance-pdf-mobile.png"});
    await page.keyboard.press("Escape");await page.setViewportSize({width:1280,height:900});
    await page.route(base+"/"+first.id,r=>r.fulfill({status:200,contentType:"text/html",body:"<html><title>Sign in</title></html>"}));await editor.getByTitle("Preview first-synthetic.pdf").click();await expect(preview.getByRole("alert")).toContainText("The server did not return a PDF");expect(await canvas.count()).toBe(0);await page.keyboard.press("Escape");await page.unroute(base+"/"+first.id);
    await editor.getByTitle("Preview tiny.png").click();await expect.poll(()=>preview.getByRole("img").evaluate(el=>el.naturalWidth)).toBe(1);await page.keyboard.press("Escape");await editor.getByRole("button",{name:"Cancel",exact:true}).click();
    expect(csp).toEqual([]);expect(errors).toEqual([]);
    console.log("PDF: both pages rendered under production CSP; different receipt no stale pixels, mobile rendered, original bytes unchanged, HTML rejected, image preview works.");
    if(process.env.PHOOEY_SETTINGS_AFTER==="1")await settings("after",true);
  }
}finally{await browser?.close();await mf.dispose();await new Promise(done=>server.close(done));}
