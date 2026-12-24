import { mkdir, copyFile } from "node:fs/promises";
import { resolve } from "node:path";

const out = resolve(process.argv[2] ?? "dist");
await mkdir(out, { recursive: true });
await copyFile("../../LICENSE", resolve(out, "LICENSE.txt"));
