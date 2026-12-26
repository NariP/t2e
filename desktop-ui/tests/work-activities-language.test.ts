import assert from "node:assert/strict";
import { test } from "node:test";
import { renderComponent } from "../../tests/support/ui.mjs";

const activities = [
  { text: "pnpm test", detail: "t2e:command:start" },
  { text: "pnpm lint", detail: "clean" },
];

for (const [language, running] of [
  ["en", "Running"],
  ["ko", "실행 중"],
] as const)
  test(`a running command line reads in the display language (${language})`, async (t) => {
    const view = await renderComponent(t, {
      setup: `import { WorkActivities } from "./components/work-activities";
        const activities = ${JSON.stringify(activities)};`,
      component: "<WorkActivities activities={activities} />",
      language,
    });
    const doc = view.doc;
    const open = async (details: Element) => {
      await view.doc.defaultView.flush(async () => {
        (details as HTMLDetailsElement).open = true;
        details.dispatchEvent(new view.doc.defaultView.Event("toggle"));
      });
    };
    await open(doc.querySelector("details.work-activities") as Element);
    for (const details of [...doc.querySelectorAll("details.work-activities details")])
      await open(details);
    const shown = [...doc.querySelectorAll("details.work-activities pre")].map(
      (pre) => pre.textContent,
    );
    assert.deepEqual(shown, [running, "clean"]);
  });
