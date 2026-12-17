import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { mountDesktop } from "../../tests/desktop/dom-fixture.mjs";
import { buildUi as build } from "../../tests/support/ui.mjs";
import { linkOrg } from "../src/lib/chat-link.ts";
import { setOrganizations } from "../src/lib/orgs.ts";

test("explicit card wins, unscoped Today never invents an organization", () => {
  setOrganizations([
    { id: "mint", name: "Mint" },
    { id: "rose", name: "Rose" },
  ]);
  assert.equal(linkOrg("mint", "rose", []), "mint");
  assert.equal(linkOrg(undefined, "rose", ["mint"]), "rose");
  assert.equal(linkOrg(undefined, "all", []), "");
  assert.equal(linkOrg(undefined, undefined, ["mint", "rose"]), "");
  assert.equal(linkOrg("removed", "rose", []), "removed");
});

test("Today link offers connection and retries only after a profile is saved", async (t) => {
  const src = resolve(import.meta.dirname, "../src");
  const bundle = await build({
    stdin: {
      resolveDir: src,
      loader: "tsx",
      contents: `
      import {createRoot} from "react-dom/client";
      import {ChatLink} from "./components/chat-link";
      createRoot(document.getElementById("root")).render(<ChatLink href="https://example.invalid/">Open page</ChatLink>);
    `,
    },
    bundle: true,
    write: false,
    jsx: "automatic",
    alias: { "@": src },
    loader: {
      ".css": "empty",
      ".svg": "dataurl",
      ".png": "dataurl",
      ".webp": "dataurl",
      ".woff2": "empty",
      ".md": "text",
    },
    define: {
      "process.env.NODE_ENV": '"production"',
      "import.meta.env.MODE": '"test"',
      "import.meta.env.DEV": "false",
    },
  });
  let saved: unknown;
  const calls: unknown[] = [];
  const row = { org: "mint", profileId: "Profile 2", label: "Mint · Team", paused: false };
  const view = mountDesktop(bundle.outputFiles[0].text, {
    async invoke(name: string, args?: { change?: unknown }) {
      if (name === "chrome_open_url") {
        calls.push(args);
        if (!saved)
          throw {
            code: "chrome_profile_required",
            message: "기본 Chrome 프로필의 연결이 해제됐어요.",
          };
        return { opened: 1 };
      }
      if (name === "chrome_link_settings") {
        if (args?.change) saved = args.change;
        return {
          profiles: [row, { ...row, profileId: "Default", label: "Paused", paused: true }],
          organizations: {},
          defaultProfile: saved,
        };
      }
      return null;
    },
  });
  t.after(view.close);
  const win = view.doc.defaultView;
  const link = await view.find(() => view.doc.querySelector("a"), "link");
  link.click();
  link.click();
  await view.button("Chrome 연결");
  assert.equal(calls.length, 1);
  const select = await view.button("조직이 없는 링크 Chrome 프로필");
  select.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  const option = await view.find(
    () => view.doc.querySelector('[role="option"]:not([aria-disabled="true"])'),
    "active profile",
  );
  assert.equal(option.textContent, "Mint · Team");
  assert.ok(!view.doc.body.textContent.includes("Paused"));
  option.dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
  await view.find(() => calls.length === 2, "retry");
  assert.deepEqual(JSON.parse(JSON.stringify(saved)), {
    scope: "global",
    org: "mint",
    profileId: "Profile 2",
  });
  assert.deepEqual(
    JSON.parse(JSON.stringify(calls)),
    Array(2).fill({ organizationId: "", url: "https://example.invalid/" }),
  );
});
