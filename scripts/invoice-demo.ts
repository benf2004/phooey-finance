import { resolve } from "node:path";
import { build, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

const folder = "business/assets/invoice-demo/";
const mime: Record<string, string> = {
  js: "text/javascript",
  mjs: "text/javascript",
  ttf: "font/ttf",
  css: "text/css",
};

// Keep the public editor independent of the authenticated application bundle.
// Its own base ensures PDF fonts and the viewer worker also resolve on the promo domain.
async function demoFiles() {
  const root = resolve(import.meta.dirname, "../apps/invoicer");
  const result = await build({
    root,
    base: "/" + folder,
    configFile: false,
    envDir: false,
    publicDir: false,
    plugins: [react()],
    logLevel: "error",
    build: {
      write: false,
      cssCodeSplit: false,
      rolldownOptions: {
        input: resolve(root, "src/client/demo.tsx"),
        output: {
          entryFileNames: "editor.js",
          assetFileNames: "[name]-[hash][extname]",
        },
      },
    },
  });
  const files = new Map<string, string | Uint8Array>();
  for (const bundle of [result].flat()) {
    if (!("output" in bundle)) throw new Error("Missing public invoice bundle");
    for (const file of bundle.output) {
      const name = file.fileName.endsWith(".css")
        ? "editor.css"
        : file.fileName;
      files.set(folder + name, file.type === "chunk" ? file.code : file.source);
    }
  }
  return files;
}

export function invoiceDemo(): Plugin {
  return {
    name: "public-invoice-editor",
    applyToEnvironment: (env) => env.name === "client",
    async generateBundle() {
      for (const [fileName, source] of await demoFiles())
        this.emitFile({ type: "asset", fileName, source });
    },
    configureServer(server) {
      let files: ReturnType<typeof demoFiles> | undefined;
      server.watcher.on("change", (path) => {
        if (path.includes("/invoicer/src/")) files = undefined;
      });
      server.middlewares.use(async (request, response, next) => {
        const path = request.url?.split("?")[0].slice(1);
        if (!path?.startsWith(folder)) return next();
        try {
          const data = (await (files ??= demoFiles())).get(path);
          if (!data) return next();
          response.setHeader(
            "Content-Type",
            mime[path.split(".").at(-1)!] ?? "application/octet-stream",
          );
          response.end(data);
        } catch (error) {
          files = undefined;
          next(error);
        }
      });
    },
  };
}
