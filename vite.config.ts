import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { invoiceDemo } from "./scripts/invoice-demo.ts";
import { pdfPreviewAssets } from "./scripts/pdf-preview-assets.ts";
import { cloudflare } from "@cloudflare/vite-plugin";
export default defineConfig({
  publicDir: "apps/finance/public",
  plugins: [invoiceDemo(), pdfPreviewAssets(), react(), cloudflare(process.env.SELF_HOSTED === "true" ? { configPath: process.env.WITH_BUDGET === "true" ? "wrangler.suite.jsonc" : "wrangler.self-hosted.jsonc" } : {})],
  build: { chunkSizeWarningLimit: 600 },
  server: { host: "127.0.0.1" },
});
