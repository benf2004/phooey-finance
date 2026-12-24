import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Plugin } from "vite";

// PDF.js's display library and its worker are bundled by Vite. Its data files
// use well-known names internally, so emit only the dependency's immutable
// resource directories at stable same-origin URLs. No CDN or receipt data.
export function pdfPreviewAssets(): Plugin {
  const root = fileURLToPath(new URL("../node_modules/pdfjs-dist/", import.meta.url));
  const files = new Map<string, string>();
  for (const folder of ["cmaps", "standard_fonts", "wasm", "iccs"]) {
    for (const item of readdirSync(resolve(root, folder), { withFileTypes: true })) {
      // Only JS image decoder fallbacks and their licenses are needed under
      // useWasm:false; do not publish the unused PDF scripting runtime.
      if (folder === "wasm" && !item.name.endsWith("_nowasm_fallback.js") && !item.name.startsWith("LICENSE")) continue;
      if (item.isFile()) files.set(folder + "/" + item.name, resolve(root, folder, item.name));
    }
  }
  files.set("LICENSE.txt", resolve(root, "LICENSE"));
  return {
    name: "finance-pdf-preview-resources",
    applyToEnvironment: (environment) => environment.name === "client",
    configureServer(server) {
      server.middlewares.use("/assets/pdfjs/", (req, res, next) => {
        if (!req.url) return next();
        const pathname = new URL(req.url, "http://localhost").pathname.replace(/^\//, "");
        const file = files.get(pathname);
        if (!file) return next();
        const type = file.endsWith(".js") ? "text/javascript" : file.endsWith(".wasm") ? "application/wasm" : file.endsWith(".txt") || file.includes("LICENSE") ? "text/plain" : "application/octet-stream";
        res.setHeader("Content-Type", type);
        res.end(readFileSync(file));
      });
    },
    generateBundle() {
      for (const [name, file] of files) this.emitFile({
        type: "asset",
        fileName: "assets/pdfjs/" + name,
        source: readFileSync(file),
      });
    },
  };
}
