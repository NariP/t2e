import { pause, ui } from "./addon-helpers.mjs";
import { openApp } from "./app.mjs";

const orgs = [
  { id: "personal", name: "Personal", color: "#487b69" },
  { id: "company-a", name: "Company A", color: "#5971a7" },
  { id: "company-b", name: "Company B", color: "#ad714c" },
];
export const directory = (current) => ({
  current,
  organizations: orgs,
  accounts: [],
  connectorBindings: [],
  defaults: [],
});
export const plain = (value) => JSON.parse(JSON.stringify(value));
export const browserCalls = (app) =>
  app.backend.calls.filter((c) => c.command === "browser_control").map((c) => c.args.request);

export async function browserApp(t, current = "company-a", commands = {}) {
  const app = await openApp(t, {
    language: "ko",
    sections: { organizations: directory(current) },
    commands,
  });
  layout(app.view);
  return { app, view: app.view, h: ui(app.view) };
}
export function layout(view) {
  const w = view.doc.defaultView;
  view.doc.documentElement.lang = "ko";
  w.Element.prototype.getBoundingClientRect = () => ({
    x: 0,
    y: 0,
    width: 900,
    height: 700,
    top: 0,
    left: 0,
    right: 900,
    bottom: 700,
  });
  Object.defineProperty(w, "innerWidth", { configurable: true, value: 1200 });
  Object.defineProperty(w, "innerHeight", { configurable: true, value: 900 });
}
export async function openBrowser(view, name) {
  if (!view.doc.querySelector("section.browser-workspace:not([hidden])"))
    await view.click("브라우저");
  return view.find(
    () => view.doc.querySelector(`section[aria-label="${name} 브라우저"]:not([hidden])`),
    `${name} browser`,
  );
}
export async function go(view, section, url) {
  const input = section.querySelector('input[aria-label="웹 주소"]');
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value").set;
  setter.call(input, url);
  input.dispatchEvent(new view.doc.defaultView.Event("input", { bubbles: true }));
  input
    .closest("form")
    .dispatchEvent(new view.doc.defaultView.Event("submit", { bubbles: true, cancelable: true }));
  await pause();
}
export async function chooseTag(view, h, option) {
  const trigger = await view.find(
    () =>
      view.doc.querySelector(
        'section.browser-workspace:not([hidden]) [role="combobox"][aria-label="웹 도구 로그인 공간"]:not([data-disabled])',
      ),
    "login space select",
  );
  h.key(trigger, "Enter");
  (
    await view.find(
      () => h.byText('[role="option"]', `${option} · 기본 로그인`),
      `${option} option`,
    )
  ).click();
  await openBrowser(view, option);
}
export async function shownTab(app, view, org, url) {
  return (
    await view.find(
      () => browserCalls(app).findLast((r) => r.kind === "show" && r.org === org && r.url === url),
      `${org} tab shown at ${url}`,
    )
  ).tab;
}
