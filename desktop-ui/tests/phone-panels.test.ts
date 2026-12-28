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
import { type Text, textFor } from "../src/lib/translation.ts";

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
  assert.match(macOnlyNotice(textFor("ko"), "터미널"), /^터미널.*Mac 전용 기능이에요$/);
});

test("a panel that only works on the Mac", () => {
  const run = (t: Text) => macOnlyNotice(t, "Terminal");
  assert.deepEqual(run(textFor("ko")), "Terminal · Mac 전용 기능이에요");
  assert.deepEqual(run(textFor("en")), "Terminal · Only on the Mac");
});

test("the name a phone shows for a Mac-only panel", (t) => {
  t.after(() => setDisplayLanguage("ko"));
  const run = () => {
    const named: string[] = [];
    openPhonePanel("terminal", {} as never, (name) => named.push(name));
    openPhonePanel("addon:x", {} as never, (name) => named.push(name));
    return named;
  };
  setDisplayLanguage("ko");
  assert.deepEqual(run(), ["터미널", "애드온"]);
  setDisplayLanguage("en");
  assert.deepEqual(run(), ["Terminal", "Add-on"]);
});
