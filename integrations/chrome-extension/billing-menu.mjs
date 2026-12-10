import { selectedBalance } from "./billing-selection.mjs";
import identity from "./identity.json" with { type: "json" };
import { PROTOCOL } from "./protocol.mjs";
const id = "t2e-selected-billing-amount";
export function attachBillingMenu(api) {
  api.runtime.onInstalled.addListener(() => {
    api.contextMenus.create(
      {
        id,
        title: "Share selected balance with T2E",
        contexts: ["selection"],
        documentUrlPatterns: [
          "https://platform.openai.com/settings/organization/billing*",
          "https://console.anthropic.com/settings/billing*",
          "https://platform.claude.com/settings/billing*",
        ],
      },
      () => void api.runtime.lastError,
    );
  });
  api.contextMenus.onClicked.addListener((info) => {
    if (info.menuItemId !== id || info.frameId > 0) return;
    const amount = selectedBalance(info.pageUrl, info.selectionText);
    if (!amount) return;
    void api.storage.local
      .get(["token", "paused"])
      .then(({ token, paused }) => {
        if (token && !paused)
          return api.runtime.sendNativeMessage(identity.host, {
            protocol: PROTOCOL,
            action: "billingSelection",
            token,
            amount,
          });
      })
      .catch(() => {});
  });
}
