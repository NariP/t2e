import { JSDOM } from "jsdom";

export function injectedPage(html, { url, rect = { width: 100, height: 24 } } = {}) {
  const dom = new JSDOM(html, { ...(url ? { url } : {}), runScripts: "outside-only" });
  dom.window.HTMLElement.prototype.getClientRects = () => [rect];
  return dom;
}
