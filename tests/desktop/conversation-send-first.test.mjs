import assert from "node:assert/strict";
import test from "node:test";
import {
  ask,
  conversationApp,
  dom,
  hold,
  problems,
  projectWith,
  release,
  releaseFollowup,
  runs,
  steerAck,
  until,
} from "./conversation-helpers.mjs";

const UNCONFIRMED = "실행기의 수신 확인을 받지 못했어요.";
const controls = [
  "대기 메시지 수정",
  "대기 메시지 삭제",
  "지금 반영",
  "다시 보내기",
  "목록에서 삭제",
];

async function running(t, waiting) {
  const app = await conversationApp(t);
  await projectWith(app);
  const view = await app.restart();
  const ui = dom(view);
  await ui.openProjects();
  await ui.click("sample-app");
  await ui.send("Fixture long run: build");
  await ui.button("작업 중단");
  const item = (text) =>
    ui
      .all(".followup-message")
      .find((el) => el.querySelector(".followup-text")?.textContent === text);
  for (const text of waiting) {
    await ui.send(text);
    await until(() => item(text), `${text} waiting`);
  }
  const [thread] = await until(async () => {
    const rows = await ask(app, { kind: "projects" });
    const list = await ask(app, {
      kind: "threads",
      space: rows[0].id,
      search: "",
      archived: false,
    });
    return list.length ? list : null;
  }, "conversation");
  const queue = async () =>
    (await ask(app, { kind: "followups", id: thread.id })).map((row) => [row.text, row.state]);
  const heading = (text) => item(text)?.querySelector(".followup-heading > span")?.textContent;
  const usable = (text) =>
    [...(item(text)?.querySelectorAll("button") ?? [])]
      .filter((b) => !b.disabled)
      .map((b) => ui.label(b))
      .filter((label) => controls.includes(label));
  const press = async (text, label) =>
    (
      await until(
        () =>
          [...(item(text)?.querySelectorAll("button") ?? [])].find(
            (b) => ui.label(b) === label && !b.disabled,
          ),
        `${label} for ${text}`,
      )
    ).click();
  const said = () =>
    ui
      .all(".work-message")
      .filter((el) => !el.closest(".followup-message") && !el.dataset.submittedMessage)
      .map((el) => [
        el.classList.contains("user") ? "user" : "reply",
        el.querySelector(".markdown")?.textContent.trim() ?? "",
      ]);
  const sent = async () => (await runs(app)).map((row) => row.text);
  const stopping = () => ui.all("button").some((b) => ui.label(b) === "작업 중단" && !b.disabled);
  return { app, ui, item, queue, heading, usable, press, said, sent, stopping };
}

test("a message sent first during a run shows as being passed on, joins the conversation once the runner confirms it, and the other messages wait for the run to end", async (t) => {
  const { app, item, queue, heading, usable, press, said, sent, stopping } = await running(t, [
    "Wait in line",
    "Also update the changelog",
    "Never pressed",
  ]);
  await press("Also update the changelog", "지금 반영");
  await until(() => heading("Also update the changelog")?.startsWith("전달 중"), "passing on");
  assert.deepEqual(usable("Also update the changelog"), []);
  assert.deepEqual(await queue(), [
    ["Also update the changelog", "sending"],
    ["Wait in line", "ready"],
    ["Never pressed", "ready"],
  ]);
  assert.equal(heading("Wait in line"), "대기 중");
  assert.equal(heading("Never pressed"), "대기 중");
  assert.deepEqual(usable("Wait in line"), ["대기 메시지 수정", "대기 메시지 삭제"]);
  assert.deepEqual(await sent(), ["Fixture long run: build"]);
  assert.ok(!said().some(([, text]) => text === "Also update the changelog"));

  await steerAck(app, "received");
  await until(
    () => !item("Also update the changelog") && said().length === 2,
    "the confirmed message in the conversation",
  );
  assert.deepEqual(said(), [
    ["user", "Fixture long run: build"],
    ["user", "Also update the changelog"],
  ]);
  assert.ok(stopping(), "the run is still going");
  assert.deepEqual(await queue(), [
    ["Wait in line", "ready"],
    ["Never pressed", "ready"],
  ]);
  assert.deepEqual(await sent(), ["Fixture long run: build"]);
  await until(() => usable("Wait in line").includes("지금 반영"), "send first available again");

  await release(app);
  await until(async () => (await sent()).length === 3, "waiting messages sent after the run");
  assert.deepEqual(await sent(), ["Fixture long run: build", "Wait in line", "Never pressed"]);
  await until(async () => (await queue()).length === 0, "queue empty");
  await until(() => said().length === 7, "every reply on screen");
  assert.deepEqual(said(), [
    ["user", "Fixture long run: build"],
    ["user", "Also update the changelog"],
    ["reply", "Long run finished after reading: Also update the changelog"],
    ["user", "Wait in line"],
    ["reply", "Local runner response to: Wait in line"],
    ["user", "Never pressed"],
    ["reply", "Local runner response to: Never pressed"],
  ]);
  assert.deepEqual(problems(app), []);
});

test("a message the runner cannot take right now goes back to the front of the queue and is sent when the run ends", async (t) => {
  const { app, queue, heading, usable, press, said, sent, stopping } = await running(t, [
    "Wait in line",
    "Later please",
  ]);
  await press("Later please", "지금 반영");
  await until(() => heading("Later please")?.startsWith("전달 중"), "passing on");
  assert.deepEqual(usable("Later please"), []);

  await steerAck(app, "defer");
  await until(() => heading("Later please") === "대기 중", "waiting again");
  assert.deepEqual(await queue(), [
    ["Later please", "ready"],
    ["Wait in line", "ready"],
  ]);
  await until(() => usable("Later please").includes("대기 메시지 삭제"), "waiting controls back");
  assert.ok(stopping(), "the run is still going");
  assert.deepEqual(await sent(), ["Fixture long run: build"]);
  assert.deepEqual(said(), [["user", "Fixture long run: build"]]);

  await release(app);
  await until(async () => (await sent()).length === 3, "deferred message sent after the run");
  assert.deepEqual(await sent(), ["Fixture long run: build", "Later please", "Wait in line"]);
  await until(async () => (await queue()).length === 0, "queue empty");
  assert.deepEqual(problems(app), []);
});

test("a message sent first that the runner never confirms is kept as failed with the reason and can be deleted or sent again", async (t) => {
  const { app, ui, item, queue, heading, usable, press, sent, stopping } = await running(t, [
    "Stop after the build",
  ]);
  const reason = (text) =>
    [...(item(text)?.querySelectorAll(".followup-error") ?? [])].map((el) => el.textContent);
  await press("Stop after the build", "지금 반영");
  await until(() => heading("Stop after the build")?.startsWith("전달 중"), "passing on");

  await release(app);
  await until(() => heading("Stop after the build") === "전송 실패", "failure shown");
  assert.deepEqual(reason("Stop after the build"), [UNCONFIRMED]);
  assert.deepEqual(await queue(), [["Stop after the build", "failed"]]);
  assert.deepEqual(usable("Stop after the build"), ["다시 보내기", "목록에서 삭제"]);
  assert.deepEqual(await sent(), ["Fixture long run: build"]);

  await press("Stop after the build", "목록에서 삭제");
  await until(async () => (await queue()).length === 0, "deleted");
  await until(() => !item("Stop after the build"), "gone from the screen");
  await until(
    () =>
      !stopping() &&
      ui
        .all('[role="combobox"]')
        .some(
          (el) =>
            el.getAttribute("aria-label")?.startsWith("실행기 선택") &&
            !el.hasAttribute("data-disabled"),
        ),
    "an idle conversation with an empty queue",
  );

  await hold(app);
  await ui.send("Fixture long run: again");
  await ui.button("작업 중단");
  await ui.send("Run the checks too");
  await until(() => item("Run the checks too"), "second message waiting");
  await press("Run the checks too", "지금 반영");
  await until(() => heading("Run the checks too")?.startsWith("전달 중"), "passing on again");
  await release(app);
  await until(() => heading("Run the checks too") === "전송 실패", "second failure shown");
  assert.deepEqual(reason("Run the checks too"), [UNCONFIRMED]);
  await press("Run the checks too", "다시 보내기");
  await until(async () => (await sent()).length === 3, "sent again");
  assert.deepEqual(await sent(), [
    "Fixture long run: build",
    "Fixture long run: again",
    "Run the checks too",
  ]);
  await until(async () => (await queue()).length === 0, "queue empty");
  await until(() => !item("Run the checks too"), "gone from the screen");
  assert.ok(!(await sent()).includes("Stop after the build"), "a deleted message is never sent");
  assert.deepEqual(problems(app), []);
});

test("a waiting message that is being sent after the run reads as being sent, not as being passed to the running agent", async (t) => {
  const { app, queue, heading, usable, sent } = await running(t, [
    "Fixture slow follow-up: tests",
    "Wait in line",
  ]);
  await release(app);
  await until(
    async () => (await queue())[0]?.[1] === "running",
    "the first waiting message taken after the run",
  );
  await until(() => heading("Fixture slow follow-up: tests") === "보내는 중…", "being sent");
  assert.deepEqual(usable("Fixture slow follow-up: tests"), []);
  assert.equal(heading("Wait in line"), "대기 중");
  assert.ok(usable("Wait in line").includes("지금 반영"));
  assert.deepEqual(await sent(), ["Fixture long run: build", "Fixture slow follow-up: tests"]);

  await releaseFollowup(app);
  await until(async () => (await queue()).length === 0, "queue empty");
  assert.deepEqual(await sent(), [
    "Fixture long run: build",
    "Fixture slow follow-up: tests",
    "Wait in line",
  ]);
  assert.deepEqual(problems(app), []);
});
