import assert from "node:assert/strict";
import { test } from "node:test";
import { renderComponent } from "../../tests/support/ui.mjs";

const saved = { service: "Sample Cloud", value: "12.5", unit: "USD", binding: null };
const kept = { service: "Other Cloud", value: "3", unit: "USD", binding: null };

test("F10-03 a balance saved while the first list is still loading stays on screen when that list arrives", async (t) => {
  const lists = new Map<string, (rows: unknown[]) => void>();
  const { doc, screen, user, find } = await renderComponent(t, {
    component: `<Balances language="ko" />`,
    setup: `import { Balances } from "./features/usage/Panel";`,
    async invoke(command: string, args: Record<string, never>) {
      const request = args as unknown as {
        section?: string;
        organization?: string;
        action?: { kind: string };
      };
      if (command === "usage_balances" && request.action?.kind === "list")
        return new Promise((resolve) => lists.set(String(request.organization), resolve));
      if (command === "usage_balances") return [saved];
      if (command === "read_profile_section" && request.section === "organizations")
        return {
          current: null,
          accounts: [],
          defaults: [],
          organizations: [
            { id: "personal", name: "Personal", color: "#487b69" },
            { id: "work", name: "Work", color: "#ad714c" },
          ],
        };
      return null;
    },
  });
  const rows = () => [...doc.querySelectorAll("li")].map((row) => row.textContent);
  await find(() => lists.size === 2, "both lists asked for");
  await user.click(await screen.findByRole("button", { name: "직접 추가하기" }));
  await user.type(screen.getByLabelText("서비스"), "Sample Cloud");
  await user.type(screen.getByLabelText("금액"), "12.5");
  await user.click(screen.getByRole("button", { name: "잔액 저장" }));
  await find(() => rows().some((row) => row?.includes("Sample Cloud")), "the saved balance");
  lists.get("personal")?.([]);
  lists.get("work")?.([kept]);
  await find(() => rows().some((row) => row?.includes("Other Cloud")), "the other list");
  assert.equal(rows().length, 2);
  assert.match(String(rows()[0]), /Personal.*Sample Cloud · 12\.5 USD/);
  assert.match(String(rows()[1]), /Work.*Other Cloud · 3 USD/);
});
