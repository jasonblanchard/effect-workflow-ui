import tailwindcss from "@tailwindcss/vite"
import { defineConfig } from "vite"

const api = process.env.WORKFLOW_UI_API ?? "http://localhost:3939"

export default defineConfig({
  plugins: [tailwindcss()],
  build: { outDir: "dist/ui" },
  server: { port: 5199, proxy: { "/rpc": api } }
})
