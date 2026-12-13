import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import {
  act,
  conversationApp,
  dom,
  ledger,
  problems,
  projectWith,
  runs,
  until,
} from "./conversation-helpers.mjs";

const block = (spec) => `Here is the form.\n\n\`\`\`t2e-ui\n${JSON.stringify(spec)}\n\`\`\``;
const form = {
  root: "card",
  elements: {
    card: { type: "Card", props: { title: "Release check" }, children: ["table", "owner", "send"] },
    table: {
      type: "Table",
      props: {
        columns: [
          { key: "step", label: "Step" },
          { key: "state", label: "State" },
        ],
        rows: [
          { step: "Build", state: "passed" },
          { step: "Deploy", state: "waiting" },
        ],
      },
    },
    owner: { type: "TextInput", props: { name: "owner", label: "Owner" } },
    send: {
      type: "RequestButton",
      props: { label: "Ask for deploy", prompt: "Deploy the release" },
    },
  },
};
const forbidden = { root: "x", elements: { x: { type: "Script", props: { code: "alert(1)" } } } };

test("a t2e-ui block in a reply draws a card, table and form; its button puts the filled request in the composer for the user to send, and an unknown element is refused", async (t) => {
  const app = await conversationApp(t);
  await projectWith(app);
  await writeFile(
    join(app.root, "fixture-replies.json"),
    JSON.stringify({ "Show the release form": block(form), "Show a script": block(forbidden) }),
  );
  const view = await app.restart();
  const ui = dom(view);
  await ui.openProjects();
  await ui.click("sample-app");
  await ui.send("Show the release form");
  await ui.shows("Release check");
  const table = await until(() => view.doc.querySelector(".work-transcript table"), "table");
  assert.deepEqual(
    [...table.querySelectorAll("tr")].map((tr) => [...tr.children].map((c) => c.textContent)),
    [
      ["Step", "State"],
      ["Build", "passed"],
      ["Deploy", "waiting"],
    ],
  );
  const owner = await until(
    () =>
      ui
        .all(".work-transcript input")
        .find(
          (el) =>
            el.closest("label")?.textContent.includes("Owner") ||
            el.getAttribute("aria-label") === "Owner",
        ),
    "owner field",
  );
  ui.type(owner, "Mina");
  await ui.click("Ask for deploy");
  const box = await ui.composer();
  await until(
    () => box.value === "Deploy the release\n\nOwner: Mina",
    "request copied into the composer",
  );
  assert.equal((await runs(app)).length, 1, "the button does not send by itself");
  ui.key(box, "Enter");
  await until(
    async () => (await runs(app)).some((row) => row.text === "Deploy the release\n\nOwner: Mina"),
    "user sent the request",
  );

  await ui.send("Show a script");
  await until(() => ui.all(".chat-block-error").length === 1, "unknown element refused");
  assert.match(ui.all(".chat-block-error")[0].textContent, /화면 구성을 확인/);
  assert.ok(!ui.text().includes("alert(1)"), "the refused element is not drawn");
  assert.deepEqual(problems(app), []);
});

const report = {
  root: "page",
  elements: {
    page: {
      type: "Stack",
      props: { direction: "horizontal", gap: "large" },
      children: [
        "heading",
        "note",
        "badge",
        "grid",
        "rule",
        "link",
        "chart",
        "diagram",
        "tabs",
        "details",
        "callout",
        "code",
        "facts",
        "list",
        "progress",
        "steps",
        "timeline",
        "compare",
        "image",
        "channel",
        "ask",
        "choices",
      ],
    },
    heading: { type: "Heading", props: { text: "Weekly status" } },
    note: { type: "Text", props: { text: "As of Tuesday", tone: "muted" } },
    badge: { type: "Badge", props: { text: "On track", tone: "success" } },
    grid: { type: "Grid", props: { columns: 3 }, children: ["metric"] },
    metric: {
      type: "Metric",
      props: { label: "Open issues", value: "12", detail: "3 fewer than last week" },
    },
    rule: { type: "Divider", props: {} },
    link: { type: "Link", props: { label: "Release notes", url: "https://docs.example/notes" } },
    chart: {
      type: "Chart",
      props: {
        type: "bar",
        title: "Weekly visits",
        unit: "k",
        data: [
          { label: "Mon", value: 4 },
          { label: "Tue", value: 6 },
        ],
      },
    },
    diagram: {
      type: "Diagram",
      props: {
        title: "System flow",
        source: "flowchart LR\n A[UI] --> B[Host]",
      },
    },
    tabs: { type: "Tabs", props: { labels: ["Plan", "Risks"] }, children: ["plan", "risks"] },
    plan: { type: "Text", props: { text: "Ship the copy first" } },
    risks: { type: "Text", props: { text: "Translation may slip" } },
    details: { type: "Details", props: { summary: "More detail" }, children: ["hidden"] },
    hidden: { type: "Text", props: { text: "Background reading" } },
    callout: {
      type: "Callout",
      props: { tone: "warning", title: "Decision needed", text: "Pick a launch day" },
    },
    code: { type: "Code", props: { code: "pnpm build", language: "sh" } },
    facts: { type: "KeyValue", props: { items: [{ label: "Owner", value: "Mina" }] } },
    list: {
      type: "List",
      props: {
        ordered: true,
        items: [
          { title: "Draft", detail: "Done on Monday", tone: "success" },
          { title: "Review", tone: "warning" },
        ],
      },
    },
    progress: { type: "Progress", props: { label: "Rollout", value: 40, detail: "2 of 5" } },
    steps: {
      type: "Steps",
      props: {
        items: [
          { title: "Build", status: "done" },
          { title: "Verify", status: "current", detail: "Running checks" },
          { title: "Publish", status: "failed" },
          { title: "Announce", status: "todo" },
        ],
      },
    },
    timeline: {
      type: "Timeline",
      props: { items: [{ time: "09:00", title: "Kickoff", detail: "Team room" }] },
    },
    compare: {
      type: "Compare",
      props: {
        columns: [
          { title: "Option A", badge: "Cheaper", points: ["One step"] },
          { title: "Option B", points: ["Two steps"] },
        ],
      },
    },
    image: {
      type: "Image",
      props: { url: "https://images.example/shot.png", alt: "Dashboard shot", caption: "Before" },
    },
    channel: {
      type: "SelectInput",
      props: {
        name: "channel",
        label: "Channel",
        options: [
          { value: "beta", label: "Beta" },
          { value: "stable", label: "Stable" },
        ],
        initial: "beta",
      },
    },
    ask: {
      type: "RequestButton",
      props: { label: "Plan the rollout", prompt: "Plan the rollout" },
    },
    choices: {
      type: "Choices",
      props: { options: [{ label: "Hold the release", prompt: "Hold the release for a day" }] },
    },
  },
};
const live = (ids) => ({
  root: "card",
  elements: {
    card: {
      type: "Card",
      props: { title: "Live data" },
      children: ["todo", "routine", "bot", "tasks"],
    },
    todo: { type: "TodoBoard", props: { period: "day", date: "2031-03-04", tag: "all" } },
    routine: { type: "Routine", props: { id: ids.routine } },
    bot: { type: "Bot", props: { id: ids.bot } },
    tasks: { type: "BotTasks", props: { id: ids.bot } },
  },
});
const drawnElsewhere = ["Card", "Table", "TextInput", "RequestButton"];

test("the remaining t2e-ui components draw in a reply: layout and text, tabs and choices that respond, and the todo, routine, bot and bot-task blocks read saved data", async (t) => {
  const app = await conversationApp(t);
  const { id: project } = await projectWith(app);
  const at = Math.floor(new Date("2031-03-04T09:00").getTime() / 1000);
  const [routine] = await app.backend.invoke("routines_control", {
    organization: "personal",
    action: {
      kind: "save",
      id: null,
      enabled: true,
      spec: {
        name: "Morning summary",
        project,
        prompt: "Summarize the synthetic notes",
        options: { runner: "codex", model: "", effort: null },
        thread: null,
        artifactRef: null,
        trigger: { kind: "clock", at, repeat: "weekdays" },
      },
    },
  });
  const { id: bot } = await act(app, { kind: "newBot", org: "personal", name: "Builder" });
  const { id: chat } = await act(app, { kind: "newThread", space: bot, title: "Builder chat" });
  await act(app, {
    kind: "delegate",
    from: chat,
    project,
    text: "Draft the launch post",
    request: "launch-post",
  });
  await act(app, {
    kind: "saveEntry",
    entry: {
      id: null,
      kind: "todo",
      org: "personal",
      project,
      day: "2031-03-04",
      tag: "",
      title: "Check the proof",
      body: "Print shop",
      source: null,
      remindAt: null,
    },
  });
  const specs = [report, live({ routine: routine.id, bot })];
  const used = new Set(specs.flatMap((spec) => Object.values(spec.elements).map((e) => e.type)));
  assert.equal(new Set([...used, ...drawnElsewhere]).size, 31, "all 31 components are covered");
  await writeFile(
    join(app.root, "fixture-replies.json"),
    JSON.stringify({
      "Show the weekly report": block(specs[0]),
      "Show live data": block(specs[1]),
    }),
  );
  const view = await app.restart();
  const ui = dom(view);
  await ui.openProjects();
  await ui.click("sample-app");
  await ui.send("Show the weekly report");
  const root = await until(() => view.doc.querySelector(".work-transcript .agent-ui"), "report");
  const one = (selector) => root.querySelector(selector);
  const texts = (selector) => [...root.querySelectorAll(selector)].map((el) => el.textContent);
  assert.ok(one(".agent-ui-stack.horizontal.gap-large"), "Stack");
  assert.ok(texts("h3").includes("Weekly status"), "Heading");
  assert.equal(one("p.muted").textContent, "As of Tuesday", "Text");
  assert.ok(root.textContent.includes("On track"), "Badge");
  assert.equal(
    one(".agent-ui-grid.cols-3 .agent-ui-metric").textContent,
    "Open issues123 fewer than last week",
    "Grid and Metric",
  );
  assert.ok(one("hr"), "Divider");
  assert.deepEqual(
    texts(".chat-chart figcaption, .chat-chart .chat-bars li > div:first-child"),
    ["Weekly visits", "Mon4k", "Tue6k"],
    "Chart",
  );
  await until(() => root.querySelector("figure.chat-diagram pre"), "Diagram");
  assert.ok(
    root.textContent.includes("System flow") &&
      one("figure.chat-diagram pre").textContent.includes("A[UI] --> B[Host]"),
    "Diagram",
  );
  assert.equal(one("details.agent-ui-details").open, false, "Details starts closed");
  assert.equal(one("details.agent-ui-details summary").textContent, "More detail");
  assert.equal(one("details.agent-ui-details div").textContent, "Background reading");
  assert.equal(one(".agent-ui-callout.warning").getAttribute("role"), "alert", "Callout");
  assert.equal(one(".agent-ui-callout").textContent, "Decision neededPick a launch day");
  assert.equal(one("pre.agent-ui-code").textContent, "pnpm build", "Code");
  assert.deepEqual(texts("dl.agent-ui-kv dt, dl.agent-ui-kv dd"), ["Owner", "Mina"], "KeyValue");
  assert.deepEqual(texts("ol.agent-ui-list li"), ["DraftDone on Monday", "Review"], "List");
  assert.ok(one("ol.agent-ui-list .agent-ui-dot.success"), "List tone");
  assert.equal(one('progress[aria-label="Rollout"]').value, 40, "Progress");
  assert.ok(one(".agent-ui-progress").textContent.includes("40%"));
  assert.deepEqual(
    [...root.querySelectorAll("ol.agent-ui-steps li")].map((li) => [
      li.className,
      li.querySelector("strong").textContent,
      li.querySelector(".sr-only").textContent,
    ]),
    [
      ["done", "Build", "완료"],
      ["current", "Verify", "진행 중"],
      ["failed", "Publish", "실패"],
      ["todo", "Announce", "예정"],
    ],
    "Steps",
  );
  assert.deepEqual(texts("ol.agent-ui-timeline time, ol.agent-ui-timeline strong"), [
    "09:00",
    "Kickoff",
  ]);
  assert.deepEqual(texts(".agent-ui-compare.cols-2 h3"), ["Option A", "Option B"], "Compare");
  assert.ok(one(".agent-ui-compare").textContent.includes("Cheaper"));
  const image = one("figure.agent-ui-image img");
  assert.deepEqual(
    [image.getAttribute("src"), image.alt, image.getAttribute("referrerpolicy")],
    ["https://images.example/shot.png", "Dashboard shot", "no-referrer"],
    "Image",
  );
  assert.equal(one("figure.agent-ui-image figcaption").textContent, "Before");

  const tab = (name) =>
    [...root.querySelectorAll('.agent-ui-tabs [role="tab"]')].find((el) => el.textContent === name);
  assert.ok(root.textContent.includes("Ship the copy first"), "first tab shown");
  assert.ok(!root.textContent.includes("Translation may slip"), "second tab hidden");
  const risks = tab("Risks");
  risks.dispatchEvent(new ui.w.MouseEvent("mousedown", { bubbles: true, button: 0 }));
  risks.click();
  ui.key(risks, "Enter");
  await until(() => root.textContent.includes("Translation may slip"), "second tab opens");

  const link = [...root.querySelectorAll("a")].find((a) => a.textContent === "Release notes");
  assert.equal(link.getAttribute("href"), "https://docs.example/notes", "Link");

  await ui.choose("Channel", "Stable");
  await ui.click("Plan the rollout");
  const box = await ui.composer();
  await until(() => box.value === "Plan the rollout\n\nChannel: stable", "select value in request");
  ui.type(box, "");
  await ui.click("Hold the release");
  await until(() => box.value === "Hold the release for a day", "choice copied to the composer");
  assert.equal((await runs(app)).length, 1, "choices and buttons do not send by themselves");
  ui.type(box, "");

  await ui.send("Show live data");
  const data = await until(
    () => ui.all(".work-transcript .agent-ui").find((el) => el.textContent.includes("Live data")),
    "live data card",
  );
  await until(
    () => data.querySelector(".journal-brief")?.textContent.includes("Check the proof"),
    "TodoBoard",
  );
  await until(
    () => data.querySelector('section[aria-label="루틴"]')?.textContent.includes("Morning summary"),
    "Routine",
  );
  await until(
    () => data.querySelector('section[aria-label="에이전트 봇"]')?.textContent.includes("Builder"),
    "Bot",
  );
  const tasks = await until(() => {
    const el = data.querySelector('section[aria-label="Builder task"] .bot-tasks-summary');
    return el?.textContent.includes("1") ? el : null;
  }, "BotTasks");
  assert.ok(tasks.textContent.includes("Builder · task"), "BotTasks title");
  assert.ok(tasks.textContent.includes("크게 보기"), "BotTasks full view button");
  assert.deepEqual(await ledger(app, "fixture-connector-calls.jsonl"), [], "nothing is fetched");
  assert.deepEqual(problems(app), []);
});
