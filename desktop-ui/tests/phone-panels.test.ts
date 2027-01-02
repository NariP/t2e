import assert from "node:assert/strict";
import test from "node:test";
import { setDisplayLanguage } from "../src/lib/error-text.ts";
import { builtinPanelIds } from "../src/lib/panel-catalog.ts";
import {
  type PhoneRoute,
  macOnlyNotice,
  openPhonePanel,
  phonePanels,
  phoneRoute,
} from "../src/lib/phone-panels.ts";
import { textFor } from "../src/lib/translation.ts";

test("every panel says how the phone opens it or that it is Mac-only", () => {
  assert.deepEqual(Object.keys(phonePanels).sort(), [...builtinPanelIds].sort());
  const opened = builtinPanelIds.filter((id) => phoneRoute(id));
  assert.deepEqual(opened.sort(), [
    "artifacts",
    "changes",
    "create",
    "deployments",
    "journal",
    "memory",
    "rename",
    "resume",
    "tasks",
    "todo",
    "workflow",
  ]);
  assert.equal(phoneRoute("terminal"), null);
  assert.equal(phoneRoute("vault-add"), null);
  assert.equal(phoneRoute("addon:sample"), null);
});

test("the phone opens a panel it has and names a Mac-only one instead of doing nothing", () => {
  const calls: string[] = [];
  const routes = [...new Set(Object.values(phonePanels))].filter(Boolean) as PhoneRoute[];
  const open = Object.fromEntries(
    routes.map((route) => [route, (org?: string) => calls.push(`${route}:${org ?? ""}`)]),
  ) as Record<PhoneRoute, (org?: string) => void>;
  const macOnly = (name: string) => calls.push(`mac:${name}`);
  openPhonePanel("deployments", open, macOnly, "team");
  openPhonePanel("tasks", open, macOnly);
  openPhonePanel("terminal", open, macOnly);
  openPhonePanel("addon:sample", open, macOnly);
  assert.deepEqual(calls, ["deployments:team", "tasks:", "mac:터미널", "mac:애드온"]);
});

test("a Mac-only panel is named and explained in the display language", (t) => {
  t.after(() => setDisplayLanguage("ko"));
  const cases = [
    { language: "ko", names: ["터미널", "애드온"], notice: "Terminal · Mac 전용 기능이에요" },
    { language: "en", names: ["Terminal", "Add-on"], notice: "Terminal · Only on the Mac" },
  ] as const;
  for (const { language, names, notice } of cases) {
    setDisplayLanguage(language);
    const named: string[] = [];
    openPhonePanel("terminal", {} as never, (name) => named.push(name));
    openPhonePanel("addon:x", {} as never, (name) => named.push(name));
    assert.deepEqual(named, names);
    assert.equal(macOnlyNotice(textFor(language), "Terminal"), notice);
  }
});
