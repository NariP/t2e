import { resolve } from "node:path";
import type { TestContext } from "node:test";
import { bundleUi, mountDesktop } from "../../tests/support/ui.mjs";
import * as prefs from "../src/features/organizations/preferences.ts";

const src = resolve(import.meta.dirname, "../src");

type Options = {
  entry: string;
  language: string;
  presets?: boolean;
  bots?: { id: string; name: string }[];
};

export async function openTierSettings(
  t: TestContext,
  { entry, language, presets = false, bots }: Options,
) {
  const code = await bundleUi(entry, {
    plugins: [
      {
        name: "tier-commands",
        setup(builder: {
          onLoad: (options: object, load: () => object) => void;
          onResolve: (options: object, find: () => object) => void;
        }) {
          builder.onLoad({ filter: /\/lib\/workspace\.ts$/ }, () => ({
            resolveDir: src,
            contents: `
            import { rendererTierPresets, rendererTiers } from "./lib/host-settings";
            window.changePreset = rendererTierPresets;
            export const nativeWorkspace = true, remoteWorkspace = false;
            window.requests = [];
            export async function call(name, args) {
              if (name === "model_catalog") return [];
              if (${presets} && name === "tier_presets") return rendererTierPresets(args);
              if (name !== "model_tiers") throw Error(name);
              window.requests.push(args);
              return rendererTiers(args.operation, args.input, ${presets} ? args : undefined);
            }
          `,
          }));
          if (!bots) return;
          builder.onResolve({ filter: /^@\/lib\/bots$/ }, () => ({
            path: "bots",
            namespace: "stub",
          }));
          builder.onLoad({ filter: /.*/, namespace: "stub" }, () => ({
            contents: `const bots=${JSON.stringify(bots)};export const useBots=()=>bots;`,
          }));
        },
      },
    ],
  });
  let state = prefs.defaults();
  const view = mountDesktop(code, {
    async invoke(name: string, args: { value: prefs.Preferences }) {
      if (name === "read_profile_section") return state;
      if (name === "write_profile_section") {
        state = structuredClone(args.value);
        return;
      }
      throw Error(name);
    },
  });
  t.after(() => view.close());
  view.doc.documentElement.lang = language;
  view.doc.defaultView.mount();
  return { view, saved: () => state };
}
