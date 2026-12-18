import assert from "node:assert/strict";
import { test } from "node:test";
import { renderComponent, waitFor } from "../../tests/support/ui.mjs";

const entries = [
  {
    key: "v2-9",
    title: "v2.9 배포 확인",
    date: "2026-12-18",
    source: "task:work",
    tags: [],
    created: 1,
    updated: 1,
  },
  {
    key: "migration-abc",
    title: "예전 배포 기록",
    date: "2026-11-02",
    source: "migration",
    tags: ["migration"],
    created: 1,
    updated: 1,
  },
];

const log = (t: Parameters<typeof renderComponent>[0], rows: unknown[]) =>
  renderComponent(t, {
    component: `<BotWorkLog botId="b" load={load} />`,
    setup: `
      import { BotWorkLog } from "./components/bot-work-log";
      const rows = ${JSON.stringify(rows)};
      window.queries = [];
      const load = async (bot, query) => {
        window.queries.push([bot, query]);
        const shown = query ? rows.filter((row) => row.title.includes(query)) : rows;
        return { entries: shown, nextBefore: null };
      };
    `,
  });

test("the work log tab lists title, date and source newest first and reads only", async (t) => {
  const view = await log(t, entries);
  await waitFor(() => view.screen.getByText("v2.9 배포 확인"));
  const items = [...view.doc.querySelectorAll('[aria-label="작업 일지"] li')].map(
    (li) => li.textContent,
  );
  assert.equal(items.length, 2);
  assert.match(items[0] ?? "", /v2\.9 배포 확인.*2026-12-18.*task:work/u);
  assert.match(items[1] ?? "", /예전 배포 기록.*2026-11-02.*예전 기억에서 옮김/u);
  assert.equal(view.doc.querySelectorAll('[aria-label="작업 일지"] button').length, 0);
  assert.equal(view.doc.querySelectorAll('[aria-label="작업 일지"] textarea').length, 0);
});

test("searching the work log asks again with the query and shows the matches", async (t) => {
  const view = await log(t, entries);
  await waitFor(() => view.screen.getByText("v2.9 배포 확인"));
  await view.user.type(view.screen.getByRole("searchbox", { name: "작업 일지 검색" }), "예전");
  await waitFor(() => view.doc.querySelectorAll('[aria-label="작업 일지"] li').length === 1);
  const queries = (view.doc.defaultView as unknown as { queries: [string, string][] }).queries;
  assert.equal(JSON.stringify(queries.at(-1)), JSON.stringify(["b", "예전"]));
  assert.ok(view.screen.getByText("예전 배포 기록"));
});

test("an empty log says so instead of showing a list", async (t) => {
  const view = await log(t, []);
  await waitFor(() => view.screen.getByText("아직 작업 일지가 없어요."));
  assert.equal(view.doc.querySelectorAll('[aria-label="작업 일지"]').length, 0);
});
