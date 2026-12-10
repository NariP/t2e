import assert from "node:assert/strict";
import test from "node:test";
import { buildDesktop, mountDesktop } from "./dom-fixture.mjs";
import { makeWorkspaceHost } from "./fixture-host.mjs";

test("Mac dictation and job events preserve the active textarea and require an explicit send", async (t) => {
  const host = await makeWorkspaceHost(t);
  const start = [];
  await host.invoke("write_profile_section", {
    section: "onboarding",
    value: { runner: "codex", language: "en", guideFinished: true },
  });
  await host.invoke("workspace_mutate", {
    request: { kind: "newThread", space: "today", title: "Interview" },
  });
  const view = mountDesktop(
    await buildDesktop(),
    {
      invoke: (command, args) => {
        if (command === "speech_input_start") {
          start.push(args);
          return Promise.resolve();
        }
        return host.invoke(command, args);
      },
    },
    { events: true },
  );
  t.after(view.close);
  await view.click("Interview");
  const input = await view.field("Message", "Note:");
  await view.click("Dictate message");
  await view.find(() => start[0], "native microphone start");
  assert.equal(start[0].language, "en");
  view.emit("t2e:speech", { id: start[0].id, state: "listening", text: "mac" });
  await view.find(() => input.value === "Note: mac", "partial draft");
  view.emit("t2e:jobs", {});
  await view.find(() => input.isConnected && input.disabled, "same editor while recording");
  view.emit("t2e:speech", { id: start[0].id, state: "done", text: "macOS" });
  await view.find(() => input.value === "Note: macOS" && !input.disabled, "final draft");
  assert.equal(host.calls.filter((c) => c.command === "workspace_run").length, 0);
  await view.click("Send");
  await view.find(
    () => view.doc.body.textContent.includes("Local runner response"),
    "explicit dispatch",
  );
  assert.equal(host.calls.filter((c) => c.command === "workspace_run").length, 1);
});
