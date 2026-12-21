import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const headers = { "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Embedder-Policy": "require-corp" };
export default defineConfig({
  server: { headers }, preview: { headers },
  plugins: [react()],
  base: "./",
  worker: { format: "es" },
});
