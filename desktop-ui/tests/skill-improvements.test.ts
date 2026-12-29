import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";
import { mountDesktop, waitFor } from "../../tests/desktop/dom-fixture.mjs";
import { buildUi as build } from "../../tests/support/ui.mjs";

async function bundle() {
  const dir = resolve(import.meta.dirname, "..");
  const result = await build({
    stdin: {
      resolveDir: dir,
      loader: "tsx",
      contents: `
 import {createRoot} from "react-dom/client";
 import {SkillImprovementsSection} from "./src/components/skill-improvements-section";
 createRoot(document.querySelector("#root")).render(<SkillImprovementsSection org="team" onChanged={()=>window.changed=true}/>);
 `,
    },
    alias: { "@": resolve(dir, "src") },
    bundle: true,
    write: false,
    format: "iife",
    jsx: "automatic",
    loader: { ".css": "empty" },
    define: { "process.env.NODE_ENV": '"production"' },
  });
  return result.outputFiles[0].text;
}

test("applied skills compare rates, allow rollback on regression and show pending samples", async (t) => {
  const decisions = [];
  const view = mountDesktop(await bundle(), {
    async invoke(name, args) {
      if (name === "skill_improvement_list_org") {
        assert.equal(args.organization, "team");
        return {
          proposals: [1, 2, 3].map((id) => ({
            id,
            org_scope: args.organization,
            patch: `fix ${id}`,
            applied_skill: `repeat-${id}`,
            state: "applied",
            verification:
              id === 3
                ? null
                : {
                    before_samples: 10,
                    after_samples: 5,
                    before_rate: 0.8,
                    after_rate: id === 1 ? 0.6 : 1,
                    before_correction_rate: 0.2,
                    after_correction_rate: id === 1 ? 0.4 : 0,
                  },
          })),
        };
      }
      if (name === "skill_improvement_decide") {
        decisions.push({ ...args });
        return { id: args.id };
      }
      throw new Error(name);
    },
  });
  t.after(() => view.close());
  const doc = view.doc;
  await waitFor(() => doc.querySelector(".before-after-card"), "verification card", { doc });
  const cards = doc.querySelectorAll(".before-after-card");
  assert.equal(cards.length, 2);
  assert.match(cards[0].textContent, /80% → 60%/);
  assert.match(cards[0].textContent, /10 → 5/);
  assert.match(cards[0].textContent, /fix 1/);
  assert.equal(cards[1].querySelectorAll("button").length, 1);
  assert.match(doc.body.textContent, /5건부터 비교|5 needed/);
  assert.match(doc.body.textContent, /repeat-3/);
  cards[0].querySelector("button").click();
  await waitFor(() => doc.defaultView.changed, "skill refresh", { doc });
  assert.deepEqual(decisions, [{ organization: "team", id: 1, decision: "rollback" }]);
  cards[1].querySelector("button").click();
  await waitFor(() => !doc.querySelector(".before-after-card"), "dismissal", { doc });
  assert.deepEqual(decisions[1], { organization: "team", id: 2, decision: "dismiss" });
  doc.querySelector("button").click();
  await waitFor(() => !doc.querySelector("h3"), "empty state", { doc });
  assert.deepEqual(decisions[2], { organization: "team", id: 3, decision: "rollback" });
});
