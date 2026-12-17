import { actions, always, weighted } from "@antithesishq/bombadil";
import { type ActionTemplate, extract } from "@antithesishq/bombadil/browser";
import { defaultActions } from "@antithesishq/bombadil/browser/defaults";
export * from "@antithesishq/bombadil/browser/defaults/properties";

const wait = actions<ActionTemplate>(() => ["Wait"]);
export const explore = weighted<ActionTemplate>([
  [20, defaultActions],
  [1, wait],
]);

const activeTabs = extract(({ document }) =>
  [...document.querySelectorAll('[role="tablist"]')].map(
    (tabs) =>
      [...tabs.querySelectorAll('[role="tab"][aria-selected="true"]')].filter(
        (tab) => tab.closest('[role="tablist"]') === tabs,
      ).length,
  ),
);
const emptyComposers = extract(
  ({ document }) =>
    [...document.querySelectorAll(".thread form")].filter((form) => {
      const text = form.querySelector("textarea");
      const send = form.querySelector<HTMLButtonElement>('button[type="submit"]');
      return text && send && !text.value.trim() && !send.disabled;
    }).length,
);
const exposedPassword = extract(({ document }) =>
  [...document.querySelectorAll("input")].some(
    (field) => field.autocomplete === "current-password" && field.type !== "password",
  ),
);
export const one_active_tab_per_tab_list = always(() => activeTabs.current.every((n) => n <= 1));
export const sending_requires_text = always(() => emptyComposers.current === 0);
export const password_fields_are_masked = always(() => !exposedPassword.current);

const fixtureViolation = extract(({ document }) =>
  document.documentElement.hasAttribute("data-fixture-violation"),
);
export const no_blocked_resources = always(() => !fixtureViolation.current);
