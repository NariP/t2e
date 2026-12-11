import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { ui } from "./addon-helpers.mjs";
import { openApp } from "./app.mjs";

const plain = (value) => JSON.parse(JSON.stringify(value));
const directory = (current) => ({
  current,
  organizations: [
    { id: "personal", name: "Personal", color: "#487b69" },
    { id: "company-a", name: "Company A", color: "#5971a7" },
  ],
  accounts: [],
  connectorBindings: [],
  defaults: [],
});

async function connections(t, current, check) {
  const sent = [];
  const app = await openApp(t, {
    language: "ko",
    sections: { organizations: directory(current) },
    commands: {
      provider_check: (args) => {
        sent.push(plain(args));
        return check(args);
      },
    },
  });
  const view = app.view;
  const h = ui(view);
  view.doc.documentElement.lang = "ko";
  const open = async () => {
    h.key(await view.button("더 보기"), "Enter");
    (await view.find(() => h.byText('[role="menuitem"]', "계정·금고"), "vault menu item")).click();
    const trigger = await view.find(() => h.byText('[role="tab"]', "AI 연결"), "AI 연결 tab");
    h.mouse(trigger);
    return view.find(() => {
      const body = view.doc.getElementById(trigger.getAttribute("aria-controls"));
      return body?.getAttribute("data-state") === "active" && body.querySelector(".tool-pane")
        ? body
        : null;
    }, "AI 연결 panel");
  };
  const choose = async (label, option) => {
    const trigger = await view.find(
      () => view.doc.querySelector(`[role="combobox"][aria-label="${label}"]:not([data-disabled])`),
      `${label} select`,
    );
    h.key(trigger, "Enter");
    (await view.find(() => h.byText('[role="option"]', option), `${option} option`)).click();
    await view.find(() => trigger.textContent.includes(option), `${option} chosen`);
  };
  const providers = () => app.backend.invoke("read_app_data", { key: "providers" });
  return { app, view, h, sent, open, choose, providers };
}

test("F08-15 a local ComfyUI connection is saved from the AI connections tab and checked only when the button is pressed, showing the devices the server reports (ComfyUI stood in at the provider_check boundary)", async (t) => {
  const s = await connections(t, "company-a", () => ({ devices: ["Synthetic GPU 0", "cpu"] }));
  const panel = await s.open();
  await s.view.click("연결 추가");
  const dialog = await s.view.find(() => s.view.doc.querySelector('[role="dialog"]'), "dialog");
  s.h.type(
    await s.view.find(() => dialog.querySelector("label input[required]"), "name"),
    "Studio Mac",
  );
  await s.choose("서비스", "ComfyUI · ComfyUI 워크플로");
  await s.view.find(
    () => dialog.textContent.includes("요청 서버: http://127.0.0.1:8188"),
    "request server",
  );
  assert.ok(
    !dialog.querySelector('[role="combobox"][aria-label="연결 계정"]'),
    "a local server needs no vault account",
  );
  await s.view.click("저장");
  const select = await s.view.find(() => {
    const el = panel.querySelector('[role="combobox"][aria-label="사용할 AI 연결"]');
    return el?.textContent.includes("Studio Mac") ? el : null;
  }, "saved connection selected");
  assert.equal(select.textContent.trim(), "Studio Mac · company-a");
  const rows = await s.providers();
  assert.equal(rows.length, 1);
  const { id, ...stored } = rows[0];
  assert.match(id, /^[0-9a-f-]{36}$/);
  assert.deepEqual(stored, {
    org: "company-a",
    label: "Studio Mac",
    service: "comfyui",
    accountId: "",
    model: "workflow",
  });
  assert.deepEqual(s.sent, [], "saving does not contact the server");

  await s.view.click("연결 확인");
  const result = await s.view.find(
    () => [...panel.querySelectorAll("output")].find((o) => o.textContent.includes("연결됐어요")),
    "check result",
  );
  assert.equal(result.textContent, "연결됐어요 · Synthetic GPU 0, cpu");
  assert.deepEqual(s.sent, [{ org: "company-a", providerId: id }]);
  assert.ok(!panel.querySelector('[role="alert"]'));

  const view = await s.app.restart();
  view.doc.documentElement.lang = "ko";
  assert.deepEqual(plain(await s.providers()), plain(rows), "the connection is kept after restart");
  assert.equal(s.sent.length, 1, "reopening the app does not check again");
  assert.deepEqual(
    s.app.errors.filter(([command]) => command.startsWith("provider_")),
    [],
  );
});

test("F08-15 a failed connection check shows a plain message instead of the transport error, clears on the next success and asks with the connection's own organization from the All scope", async (t) => {
  let reply = () => {
    throw Error("error sending request for url (http://127.0.0.1:8188/system_stats)");
  };
  const s = await connections(t, null, () => reply());
  const id = randomUUID();
  await s.app.backend.invoke("mutate_app_record", {
    key: "providers",
    id,
    value: {
      id,
      org: "company-a",
      label: "Studio Mac",
      service: "comfyui",
      accountId: "",
      model: "workflow",
    },
    expected: null,
  });
  const panel = await s.open();
  await s.view.find(
    () =>
      panel
        .querySelector('[role="combobox"][aria-label="사용할 AI 연결"]')
        ?.textContent.includes("Studio Mac"),
    "connection listed",
  );
  assert.deepEqual(s.sent, [], "listing does not contact the server");

  await s.view.click("연결 확인");
  const alert = await s.view.find(() => panel.querySelector('[role="alert"]'), "check error");
  assert.match(alert.textContent, /^ComfyUI 연결을 확인하지 못했어요\./);
  assert.doesNotMatch(alert.textContent, /127\.0\.0\.1|system_stats|error sending/);
  assert.ok(!panel.textContent.includes("연결됐어요"));
  assert.deepEqual(s.sent, [{ org: "company-a", providerId: id }]);

  reply = () => ({ devices: [] });
  await s.view.click("연결 확인");
  await s.view.find(() => panel.textContent.includes("연결됐어요 · ComfyUI 서버"), "second check");
  assert.ok(!panel.querySelector('[role="alert"]'), "the earlier error is cleared");
  assert.deepEqual(s.sent, [
    { org: "company-a", providerId: id },
    { org: "company-a", providerId: id },
  ]);
});
