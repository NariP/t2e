import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  cleanEarlyDashes,
  evidenceBadge,
  parseEarlyAnswer,
  planLabel,
} from "../src/lib/early-answer.ts";
import { type Text, textFor } from "../src/lib/translation.ts";

const fenced = (heading: string, payload: object) =>
  `${heading}\n\`\`\`t2e-early-answer\n${JSON.stringify(payload)}\n\`\`\``;

describe("early-answer parser", () => {
  it("parses structured numbered items, modification plan, and direct evidence", () => {
    const raw =
      "먼저 답 · Sample task with two causes: " +
      "1) Slow start = loader.ts:26-36 blocks the page -- fixed order. " +
      "2) Repeated work = only five presets — render another. " +
      "수정 계획: Replace the loader in a separate version. " +
      "근거: 직접 확인 · The diagnosis note -- measured lines";
    const parsed = parseEarlyAnswer(raw);
    assert.ok(parsed);
    assert.equal(parsed.task, "Sample task with two causes");
    assert.equal(parsed.items.length, 2);
    assert.equal(parsed.items[0].index, "1");
    assert.equal(parsed.items[0].label, "Slow start");
    assert.equal(parsed.items[0].description, "loader.ts:26-36 blocks the page - fixed order.");
    assert.equal(parsed.items[1].label, "Repeated work");
    assert.equal(parsed.items[1].description, "only five presets - render another.");
    assert.equal(parsed.plan, "Replace the loader in a separate version.");
    assert.equal(parsed.confidence, "직접 확인");
    assert.equal(parsed.basis, "The diagnosis note - measured lines");
  });

  it("parses newline-separated backend format with inferred evidence", () => {
    const raw =
      "먼저 답 · Bridge\nThe branch was made by account-b.\n근거: 추정 · author of commit";
    const parsed = parseEarlyAnswer(raw);
    assert.ok(parsed);
    assert.equal(parsed.task, "Bridge");
    assert.equal(parsed.intro, "The branch was made by account-b.");
    assert.equal(parsed.items.length, 0);
    assert.equal(parsed.confidence, "추정");
    assert.equal(parsed.basis, "author of commit");
  });

  it("parses structured t2e-early-answer JSON block with lead, items, plan, evidence, and caveats", () => {
    const payload = {
      task: "Sample: items that were not uploaded",
      lead: "The brief leaves out the budget and the end rule.",
      items: [
        { label: "Stored record", detail: "source 6,000 a day, watch 4,000" },
        { label: "Second set", detail: "14,000 a day, no test running" },
      ],
      plan: "Confirm the missing values, then export the upload sheet again.",
      confidence: "직접 확인",
      basis: "Read-only query of the sample database",
      caveats: ["The live state was not queried"],
    };
    const parsed = parseEarlyAnswer(
      fenced("먼저 답 · Sample: items that were not uploaded", payload),
    );
    assert.ok(parsed);
    assert.equal(parsed.task, "Sample: items that were not uploaded");
    assert.equal(parsed.intro, "The brief leaves out the budget and the end rule.");
    assert.equal(parsed.items.length, 2);
    assert.deepEqual(parsed.items[0], {
      index: "1",
      label: "Stored record",
      description: "source 6,000 a day, watch 4,000",
    });
    assert.deepEqual(parsed.items[1], {
      index: "2",
      label: "Second set",
      description: "14,000 a day, no test running",
    });
    assert.equal(parsed.plan, "Confirm the missing values, then export the upload sheet again.");
    assert.equal(parsed.confidence, "직접 확인");
    assert.equal(parsed.basis, "Read-only query of the sample database");
    assert.deepEqual(parsed.caveats, ["The live state was not queried"]);
  });

  it("splits legacy prose wall-of-text label-colon sentences into structured items", () => {
    const raw =
      "먼저 답 · Sample: list what was not uploaded (read only)\n" +
      "Right. The brief only turns the items off and leaves out the budget, period and source. " +
      "Stored record: same as the defaults (source 6,000, watch 4,000). " +
      "Second set: 14,000 a day, no test running. " +
      "Third set: budget 20,000, source test C. " +
      "Fourth set: budget 16,000, needs confirmation.\n" +
      "근거: 직접 확인 · Read-only query of the sample database, a record and not the live state.";
    const parsed = parseEarlyAnswer(raw);
    assert.ok(parsed);
    assert.equal(parsed.task, "Sample: list what was not uploaded (read only)");
    assert.equal(
      parsed.intro,
      "Right. The brief only turns the items off and leaves out the budget, period and source.",
    );
    assert.deepEqual(
      parsed.items.map((item) => item.label),
      ["Stored record", "Second set", "Third set", "Fourth set"],
    );
    assert.equal(parsed.confidence, "직접 확인");
    assert.equal(
      parsed.basis,
      "Read-only query of the sample database, a record and not the live state.",
    );
  });

  it("recognises the card by its fenced block whatever language heads it", () => {
    const payload = { task: "Bridge", lead: "Lead.", confidence: "direct", basis: "log" };
    for (const heading of ["Early answer · Bridge", "먼저 답 · Bridge"]) {
      const parsed = parseEarlyAnswer(fenced(heading, payload));
      assert.ok(parsed, heading);
      assert.equal(parsed.task, "Bridge");
      assert.equal(parsed.intro, "Lead.");
      assert.equal(parsed.confidence, "direct");
    }
    assert.equal(
      parseEarlyAnswer(fenced("Early answer · Bridge", payload).replace("\n", "\n\n")),
      null,
    );
    assert.equal(
      parseEarlyAnswer("Early answer · Bridge\nThe branch was made by account-b."),
      null,
    );
  });

  it("returns null for normal assistant messages", () => {
    assert.equal(parseEarlyAnswer("An ordinary reply."), null);
    assert.equal(cleanEarlyDashes("one — two -- three"), "one - two - three");
  });
});

it("an early answer's remaining checks", () => {
  const run = (t: Text) => {
    const block = (planKind: string) =>
      parseEarlyAnswer(
        `먼저 답 · Task\n\`\`\`t2e-early-answer\n${JSON.stringify({ lead: "Lead", plan: "Do it", planKind })}\n\`\`\``,
      );
    const remaining = block("remaining");
    const plain = block("fix");
    return [remaining && planLabel(t, remaining), plain && planLabel(t, plain)];
  };
  assert.deepEqual(run(textFor("ko")), ["남은 확인", undefined]);
  assert.deepEqual(run(textFor("en")), ["Still to check", undefined]);
});

it("an early answer's evidence badge, from the code and from stored Korean words", () => {
  const run = (t: Text) =>
    ["direct", "inferred", "직접 확인", "추정", "Hunch"].map((confidence) => {
      const answer = parseEarlyAnswer(
        `Early answer · Task\n\`\`\`t2e-early-answer\n${JSON.stringify({ lead: "Lead", confidence })}\n\`\`\``,
      );
      return answer && evidenceBadge(t, answer);
    });
  assert.deepEqual(run(textFor("ko")), [
    { label: "직접 확인", isDirect: true },
    { label: "추정", isDirect: false },
    { label: "직접 확인", isDirect: true },
    { label: "추정", isDirect: false },
    { label: "Hunch", isDirect: false },
  ]);
  assert.deepEqual(run(textFor("en")), [
    { label: "Checked directly", isDirect: true },
    { label: "Inferred", isDirect: false },
    { label: "Checked directly", isDirect: true },
    { label: "Inferred", isDirect: false },
    { label: "Hunch", isDirect: false },
  ]);
});
