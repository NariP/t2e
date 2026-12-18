import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { mountDesktop } from "../../tests/desktop/dom-fixture.mjs";
import { buildUi as build } from "../../tests/support/ui.mjs";

test("TaskOutcomeCard opens by default for delegated bot-task conversations and collapses for regular chats", async (t) => {
  const src = resolve(import.meta.dirname, "../src");
  const { outputFiles } = await build({
    stdin: {
      resolveDir: src,
      loader: "tsx",
      contents: `
        import { createRoot } from "react-dom/client";
        import { flushSync } from "react-dom";
        import { TaskOutcomeCard } from "./components/task-outcome-card";
        const root = createRoot(document.querySelector("#root"));
        window.draw = (outcome, defaultOpen) => flushSync(() => root.render(
          <TaskOutcomeCard key={String(defaultOpen)} outcome={outcome} defaultOpen={defaultOpen} />
        ));
      `,
    },
    alias: { "@": src },
    loader: { ".css": "empty" },
    bundle: true,
    write: false,
    jsx: "automatic",
  });
  const view = mountDesktop(outputFiles[0].text, {}, { events: true });
  t.after(() => view.close());
  const { doc } = view;

  const outcome = {
    status: "completed",
    summary: "Checked 12 active PRs and pushed fix",
    answer: "9 open PRs remain active; 3 drafts excluded.",
    evidenceKind: "direct",
    basis: "gh pr list output",
    evidence: ["gh pr list returned 12 rows", "branch pushed cleanly"],
    caveats: ["브라우저 실화면 미검증"],
    counts: { found: 12, included: 9, excluded: 3, excludedReason: "drafts" },
    remaining: [],
    source: "agent_report",
  };

  doc.defaultView.draw(outcome, true);
  const taskDetails = doc.querySelector("details.work-activities");
  assert.equal(taskDetails.open, true);
  assert.match(taskDetails.textContent, /완료 보고 · Checked 12 active PRs/);
  assert.match(taskDetails.textContent, /직접 확인 · gh pr list output/);
  assert.match(taskDetails.textContent, /전체 12건 · 포함 9건 · 제외 3건 \(drafts\)/);
  assert.match(taskDetails.textContent, /브라우저 실화면 미검증/);

  doc.defaultView.draw(outcome, false);
  const regularDetails = doc.querySelector("details.work-activities");
  assert.equal(regularDetails.open, false);
});
