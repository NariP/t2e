import { pages } from "./billing-pages.mjs";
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
        documentUrlPatterns: pages.flatMap((p) =>
          p.paths.map((path) => `https://${p.host}${path}*`),
        ),
      },
      () => void api.runtime.lastError,
    );
  });
  api.contextMenus.onClicked.addListener((info) => {
    if (info.menuItemId !== id || info.frameId > 0) return;
    const amount = selectedBalance(info.pageUrl, info.selectionText, pages);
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
