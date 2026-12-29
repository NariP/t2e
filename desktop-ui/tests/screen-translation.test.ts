import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { buildUi, mountDesktop } from "../../tests/support/ui.mjs";
import { setDisplayLanguage } from "../src/lib/error-text.ts";
import { textFor } from "../src/lib/translation.ts";

import { visitTranslations } from "../../scripts/translation-guard.mjs";

const expected = {
  "features/inbox/InboxPanel.tsx": [
    "Inbox organization",
    "Inbox",
    "Mentions, mail and comments by platform.",
    "Choose an organization",
  ],
  "features/onboarding/Onboarding.tsx": [
    "Chrome profiles",
    "Loading…",
    "Could not load connection settings.",
    "Could not complete the connection step.",
  ],
  "features/storage/WorkspaceMedia.tsx": [
    "Opening…",
    "Save file",
    "Close",
    "Previous",
    "Next",
    "Zoom out",
    "Zoom in",
    "Fit to window",
    "Keep in panel",
    "Attach files",
    "Saving attachments…",
    "Files for next message",
    "Remove from next message",
    "Attachments",
    "Attach to next message",
    "Pinned material",
    "Unpin",
  ],
  "components/ui/dialog.tsx": ["Close"],
  "components/today-workspace.tsx": ["Active Open Threads"],
  "components/usage-panel.tsx": ["{count} tokens"],
  "components/connection-guide.tsx": ["Setup complete."],
  "components/ui/toast.tsx": [
    "The storage check failed. Existing backups were kept. New backups will resume after a successful check.",
  ],
  "features/browser/ChromeImport.tsx": [
    "Imported {imported} cookies for {sites} site. Skipped {skipped} expired or unsupported. Reload open tabs and check each site's sign-in.",
    "Imported {imported} cookies for {sites} sites. Skipped {skipped} expired or unsupported. Reload open tabs and check each site's sign-in.",
    "Imported {imported} cookies for {sites} site. Reload open tabs and check each site's sign-in.",
    "Imported {imported} cookies for {sites} sites. Reload open tabs and check each site's sign-in.",
    "Import Chrome logins",
    "Chrome login import",
    "Chrome profile",
    "Select a profile",
    "Saves into",
    "Cookies with the same site, name and path are replaced. Chrome stays unchanged. macOS may ask for Chrome's Keychain access during this import only.",
    "Close Chrome import",
    "Importing…",
    "Import into this organization",
    "Couldn't bring in Chrome logins. Check Chrome and try again.",
    "Choose Chrome folder",
  ],
  "features/browser/RequestCard.tsx": [
    "Search",
    "Button",
    "Direction",
    "Up",
    "Down",
    "Link",
    "Use connected Chrome for this step.",
    "This step is unavailable on the current page.",
    "Page reviewed",
    "Search field filled",
    "Page scrolled",
    "Button clicked",
    "Link opened",
    "Could not run this step.",
    "Run reviewed step in the hidden tab",
    "Use browser result in draft",
    "Unsupported browser request",
    "Could not read Chrome results.",
    "Proposed browser step",
    "Review proposed browser step",
    "Review in conversation Chrome group",
    "Check shared Chrome results",
    "Latest result shared in this conversation",
    "Use result in draft",
    "No matching result has been shared.",
  ],
  "features/inbox/Collector.tsx": [
    "Background collection",
    "While you are logged into this Mac, check this organization's sources every 3 minutes, including when the app is closed.",
    "Stop background collection",
    "Enable background collection",
    "Last checked",
    "Sources awaiting retry",
  ],
  "features/inbox/source-presets.ts": [
    "Re-enter the migrated account key in Accounts & Vault to reconnect.",
    "Add an API key for this service in Accounts & Vault.",
  ],
  "features/inbox/source-registration.ts": ["Choose a bound account for this source."],
  "features/onboarding/ChromeExtensionInstall.tsx": [
    "Install the extension",
    "If the path is a .zip file, copy it out of the app and unzip it first. Then turn on Developer mode on Chrome's extensions page and choose Load unpacked.",
    "Open in Finder",
    "Copied",
    "Copy path",
  ],
  "features/onboarding/ChromeStep.tsx": [
    "No Chrome profiles connected.",
    "Disconnect",
    "Connect a Chrome profile",
    "Choose a Chrome profile to pair.",
    "No profiles found on this Mac. Create a profile in Chrome and try again.",
    "Pair",
    "Cancel",
    "Open the T2E extension in {profile} and enter this code.",
    "Valid for {seconds} seconds.",
    "The code expired. Select the profile to try again.",
    "Waiting for the code in the extension.",
    "Check connection",
    "Could not complete Chrome pairing.",
    "Could not load organizations.",
    "Loading organizations…",
    "Organization",
    "Choose an organization",
  ],
  "features/onboarding/CliInstallGuide.tsx": [
    "No AI CLIs were found on this Mac. Install one below, then check again.",
    "Install the selected CLI first, then check again.",
    "Install guide",
    "Check again",
  ],
  "features/onboarding/ProviderCards.tsx": [
    "Install CLI",
    "Sign in",
    "Signed in",
    "{count} profiles",
    "Loading…",
  ],
  "features/organizations/GitCards.tsx": [
    "push",
    "Resolve conflicting files and continue, or abort the rebase.",
    "Replace remote head only if it still equals",
    "Prior base commit",
  ],
  "features/organizations/GitHubLogin.tsx": [
    "Install {cli} with brew install gh or add a PAT in Accounts & Vault.",
  ],
  "features/usage/Billing.tsx": [
    "Could not read Chrome profiles.",
    "Open a supported billing page in a tab for this organization.",
    "Highlight one amount on the billing page. Right-click and choose “Share selected balance with T2E” within two minutes.",
    "No amount received. Select a value or start a new request.",
    "Could not read the amount.",
    "Select one currency amount on a billing page this add-on declares: {services}.",
    "Read selection from in-app browser",
    "Paired Chrome profile",
    "Choose profile",
    "Request Chrome selection",
    "Read selected balance",
    "Saved to service balances.",
    "Could not save the amount.",
    "Save this amount",
  ],
  "features/usage/Panel.tsx": [
    "Could not load balances.",
    "Could not update the balance.",
    "API service usage",
    "Filter organizations",
    "No balances recorded.",
    "Read connector linked",
    "Manual record",
    "Connect {service}",
    "Read balance",
    "Disconnect source",
    "Add manually",
    "Organization",
    "Service",
    "Amount",
    "Unit",
    "Save balance",
    "Cancel",
    "Balance connector",
    "Choose connector",
    "Read action",
    "Choose action",
    "Account",
    "Organization default",
    "JSON pointer to amount",
    "Save source",
  ],
} as const;

const catalog = JSON.parse(
  readFileSync(new URL("../src/lib/translation-catalog.generated.json", import.meta.url), "utf8"),
).screens;

for (const [file, keys] of Object.entries(expected)) {
  test(`${file} uses catalogued translations in English, Korean and a pack`, (ctx) => {
    ctx.after(() => setDisplayLanguage("en"));
    const source = readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8");
    const calls = new Map<string, string>();
    visitTranslations(file, source, (call) => {
      const [en, ko] = call.arguments;
      if (en?.type === "StringLiteral" && ko?.type === "StringLiteral")
        calls.set(en.value, ko.value);
    });
    const entries = Object.fromEntries(keys.map((key) => [key, `訳 ${key}`]));
    for (const key of keys) {
      const ko = calls.get(key);
      assert.ok(ko, key);
      assert.ok(Object.hasOwn(catalog, key), key);
      setDisplayLanguage("en");
      assert.equal(textFor("en")(key, ko), key);
      setDisplayLanguage("ko");
      assert.equal(textFor("ko")(key, ko), ko);
      setDisplayLanguage("en", { code: "ja", name: "日本語", entries });
      assert.equal(textFor("en")(key, ko), entries[key]);
    }
  });
}

test("the guide previews a language choice and a mounted button follows pack changes", async (ctx) => {
  const src = resolve(import.meta.dirname, "../src");
  const bundle = await buildUi({
    stdin: {
      resolveDir: src,
      loader: "tsx",
      contents: `
        import {createRoot} from "react-dom/client";
        import {flushSync} from "react-dom";
        import {setDisplayLanguage} from "./lib/error-text";
        import {GuideStepper} from "./features/onboarding/GuideStepper";
        import {LatestMessageButton} from "./components/latest-message-button";
        const root = createRoot(document.getElementById("root"));
        window.show = (choice, base, pack) => {
          flushSync(() => setDisplayLanguage(base, pack));
          flushSync(() => root.render(<><GuideStepper step={2} language={choice}/><LatestMessageButton onClick={() => {}}/></>));
        };
      `,
    },
    alias: { "@": src },
    bundle: true,
    loader: { ".css": "empty" },
    write: false,
    jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"' },
  });
  const ui = mountDesktop(bundle.outputFiles[0].text, {});
  ctx.after(() => ui.close());
  const { show } = ui.doc.defaultView as unknown as {
    show: (choice: string, base: string, pack?: unknown) => void;
  };
  const check = (title: string, label: string) => {
    assert.equal(ui.doc.querySelector("h3")?.textContent, title);
    const button = ui.doc.querySelector(".latest-message-button button");
    assert.equal(button?.getAttribute("aria-label"), label);
  };
  show("en", "en");
  check("Display language", "Go to the latest message");
  show("ko", "ko");
  check("표시 언어", "최신 메시지로 이동");
  const pack = {
    code: "ja",
    name: "日本語",
    entries: { "Display language": "表示言語", "Go to the latest message": "最新へ" },
  };
  show("en", "en", pack);
  check("表示言語", "最新へ");
  show("ko", "en", pack);
  check("표시 언어", "最新へ");
});
