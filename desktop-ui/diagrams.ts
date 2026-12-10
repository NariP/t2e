import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import type { Plugin } from "vite";

const mermaid = createRequire(import.meta.url).resolve("mermaid/dist/mermaid.min.js");
export function diagrams(): Plugin {
  const fileName = "diagrams/mermaid.min.js";
  return {
    name: "t2e-local-diagrams",
    configureServer(server) {
      server.middlewares.use(`/${fileName}`, async (_, response, next) => {
        try {
          response.setHeader("Content-Type", "text/javascript");
          response.end(await readFile(mermaid));
        } catch (error) {
          next(error);
        }
      });
    },
    async generateBundle() {
      this.emitFile({ type: "asset", fileName, source: await readFile(mermaid) });
    },
  };
}
