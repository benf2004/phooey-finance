import { randomBytes } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";

const suite = process.argv.includes("--suite");
const file = new URL(
  suite ? "../../../.dev.vars" : "../.dev.vars",
  import.meta.url,
);
const current = await readFile(file, "utf8").catch((e) => {
  if (e.code === "ENOENT") return "";
  throw e;
});
const required = ["ADMIN_KEY", "BUDGET_SECRET"];
if (suite) required.push("ENCRYPTION_KEY");
const missing = required.filter(
  (name) => !new RegExp("^\\s*" + name + "\\s*=", "m").test(current),
);
if (missing.length) {
  const values = missing
    .map(
      (name) =>
        name +
        '="' +
        randomBytes(32).toString(name === "ENCRYPTION_KEY" ? "base64" : "hex") +
        '"',
    )
    .join("\n");
  await writeFile(
    file,
    (current && !current.endsWith("\n") ? "\n" : "") + values + "\n",
    { mode: 0o600, flag: "a" },
  );
}
console.log(
  "Check " +
    (suite ? "the repository root" : "apps/budget") +
    "/.dev.vars for the local Owner's ADMIN_KEY. Existing values are preserved.",
);
