import { fileURLToPath } from "node:url";
import babel from "@rolldown/plugin-babel";
import tailwindcss from "@tailwindcss/vite";
import react, { reactCompilerPreset } from "@vitejs/plugin-react";
import { defineConfig } from "vite";

import { diagrams } from "./diagrams";
import { renderProfile } from "./render-profile";

export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  plugins: [react(), babel({ presets: [reactCompilerPreset()] }), tailwindcss(), diagrams()],
  publicDir: "../public",
  resolve: {
    dedupe: ["react", "react-dom"],
    alias: [
      ...Object.entries(renderProfile()).map(([find, replacement]) => ({ find, replacement })),
      { find: "@", replacement: fileURLToPath(new URL("./src", import.meta.url)) },
    ],
  },
  build: {
    outDir: "../dist",
    emptyOutDir: true,
    rolldownOptions: {
      input: {
        main: fileURLToPath(new URL("./index.html", import.meta.url)),
        remote: fileURLToPath(new URL("./remote/index.html", import.meta.url)),
      },
    },
  },
  server: { host: "127.0.0.1", port: 1431, strictPort: true },
  clearScreen: false,
});
