import { always } from "@antithesishq/bombadil";
import { extract } from "@antithesishq/bombadil/browser";
export * from "@antithesishq/bombadil/browser/defaults";

const activeTools = extract(({ document }) =>
  [...document.querySelectorAll(".workbench")].map(
    (workbench) => workbench.querySelectorAll('[role="tab"][aria-selected="true"]').length,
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
export const one_active_panel_per_conversation = always(() =>
  activeTools.current.every((n) => n <= 1),
);
export const sending_requires_text = always(() => emptyComposers.current === 0);
export const password_fields_are_masked = always(() => !exposedPassword.current);

const fixtureViolation = extract(({ document }) =>
  document.documentElement.hasAttribute("data-fixture-violation"),
);
export const only_mocked_operations = always(() => !fixtureViolation.current);
