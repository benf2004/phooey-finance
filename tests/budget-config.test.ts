import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { sqlite } from "./fixtures/hosted";

it("generates one private Budget service, verifies distinct DBs, and leaves existing registries intact", () => {
  const dir = mkdtempSync(join(tmpdir(), "budget-manifest-"));
  const source = join(dir, "fixture.json");
  const slots = ["west", "east-a"].map((id) => ({
    id,
    origin: "https://" + id + ".test",
    databaseId: randomUUID(),
    invoiceDatabaseId: randomUUID(),
    budgetDatabaseId: randomUUID(),
  }));
  const manifest = {
    logoDevPublishableKey: "pk_test",
    appOrigin: "https://app.example.test",
    portalOrigin: "https://site.example.test",
    budgetOrigin: "https://budget.example.test",
    budgetPromoOrigin: "https://getbudget.example.test",
    budgetSourceUrl: "https://github.com/owner/suite/tree/" + "a".repeat(40),
    controlDatabaseId: randomUUID(),
    slots,
  };
  const generate = () => {
    writeFileSync(source, JSON.stringify(manifest));
    execFileSync(
      process.execPath,
      ["scripts/configure-hosted.mjs", source, dir],
      { stdio: "pipe" },
    );
  };
  const file = (name: string) =>
    JSON.parse(readFileSync(join(dir, name + ".json"), "utf8"));
  try {
    generate();
    const budget = file("budget"),
      portal = file("portal");
    expect(budget.vars.LOGO_DEV_PUBLISHABLE_KEY).toBe("pk_test");
    expect(file("west").vars.LOGO_DEV_PUBLISHABLE_KEY).toBe("pk_test");
    expect(file("east-a").vars.LOGO_DEV_PUBLISHABLE_KEY).toBe("pk_test");
    expect(portal.vars).not.toHaveProperty("LOGO_DEV_PUBLISHABLE_KEY");
    expect(file("west-invoicer").vars).not.toHaveProperty("LOGO_DEV_PUBLISHABLE_KEY");
    manifest.logoDevPublishableKey = "sk_invalid";
    expect(generate).toThrow();
    manifest.logoDevPublishableKey = "pk_test";
    expect(portal.vars.BUDGET_PROMO_ORIGIN).toBe(manifest.budgetPromoOrigin);
    expect(budget.vars.BUDGET_PROMO_ORIGIN).toBe(manifest.budgetPromoOrigin);
    expect(portal.vars.BUDGET_SOURCE_URL).toBe(manifest.budgetSourceUrl);
    expect(portal.routes).toContainEqual({
      pattern: "getbudget.example.test",
      custom_domain: true,
    });
    expect(portal.services).toContainEqual({
      binding: "BUDGET",
      service: budget.name,
    });
    expect(budget.workers_dev).toBe(false);
    expect(budget.routes).toBeUndefined();
    expect(
      budget.d1_databases.map((d: { database_id: string }) => d.database_id),
    ).toEqual([
      manifest.controlDatabaseId,
      ...slots.map((s) => s.budgetDatabaseId),
    ]);
    expect(file("west").d1_databases).toHaveLength(2);
    const { raw } = sqlite("apps/account/hosted/migrations");
    const sql = readFileSync(join(dir, "register.sql"), "utf8");
    raw.exec(sql);
    raw.exec("UPDATE budget_households SET state='retired' WHERE id='west'");
    raw.exec(sql);
    expect(
      raw.prepare("SELECT count(*) n FROM budget_households").get()?.n,
    ).toBe(2);
    expect(
      raw.prepare("SELECT state FROM budget_households WHERE id='west'").get()
        ?.state,
    ).toBe("retired");
    raw.close();
    const promo = manifest.budgetPromoOrigin;
    manifest.budgetPromoOrigin = manifest.budgetOrigin;
    expect(generate).toThrow();
    manifest.budgetPromoOrigin = promo;
    manifest.budgetSourceUrl = "https://github.com/owner/suite/tree/main";
    expect(generate).toThrow();
    manifest.budgetSourceUrl =
      "https://github.com/owner/suite/tree/" + "a".repeat(40);
    slots[1].budgetDatabaseId = slots[0].databaseId;
    expect(generate).toThrow();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("keeps the dedicated account custom domain on its private edge and retains provisioned reviewer bindings",()=>{
 const dir=mkdtempSync(join(tmpdir(),"account-edge-manifest-"));
 try{
  const slots=["beta01","reviewer01"].map(id=>({id,origin:"https://"+id+".example.test",databaseId:randomUUID(),invoiceDatabaseId:randomUUID(),budgetDatabaseId:randomUUID()}));
  const manifest={appOrigin:"https://finance.phooey.foo",portalOrigin:"https://getfinance.phooey.foo",accountOrigin:"https://account.phooey.foo",accountEdge:true,budgetOrigin:"https://budget.phooey.foo",melodyClient:"phooey-finance",separateBudgetLogin:true,budgetInviteMailService:"phooey-budget-invite-mail",controlDatabaseId:randomUUID(),slots};
  const source=join(dir,"fixture.json");writeFileSync(source,JSON.stringify(manifest));
  execFileSync(process.execPath,["scripts/configure-hosted.mjs",source,dir],{stdio:"pipe"});
  const file=(name:string)=>JSON.parse(readFileSync(join(dir,name+".json"),"utf8"));
  const portal=file("portal"),edge=file("account-edge"),budget=file("budget");
  expect(portal.routes).not.toContainEqual({pattern:"account.phooey.foo",custom_domain:true});
  expect(edge.routes).toEqual([{pattern:"account.phooey.foo",custom_domain:true}]);
  expect(edge.services).toEqual([{binding:"GATEWAY",service:"phooey-hosted-portal"}]);
  expect(portal.services).toContainEqual({binding:"WORKSPACE_SERVICE_reviewer01",service:"phooey-hosted-reviewer01"});
  expect(portal.services).toContainEqual({binding:"BUDGET_INVITE_MAIL",service:"phooey-budget-invite-mail"});
  expect(portal.vars.SEPARATE_SIGNINS).toBe("true");
  expect(budget.d1_databases.some((d:any)=>d.binding==="BUDGET_DB_reviewer01"&&d.database_id===slots[1].budgetDatabaseId)).toBe(true);
  expect(budget.vars.PORTAL).toBe("https://account.phooey.foo");
 }finally{rmSync(dir,{recursive:true,force:true})}
});
