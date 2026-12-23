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
    const { raw } = sqlite("hosted/migrations");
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
