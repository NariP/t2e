import { pagePatterns, terms } from "./recognition.mjs";
import { pageFn } from "./runtime.mjs";
const patterns = {
  pin_labels: new RegExp(terms("pin_labels"), "i"),
  code_labels: new RegExp(terms("code_labels"), "i"),
  card_labels: new RegExp(terms("card_labels"), "i"),
  identity_labels: new RegExp(terms("identity_labels"), "i"),
};
function privateFieldsPage(patterns) {
  const visible = (e) =>
    e.getClientRects().length > 0 &&
    getComputedStyle(e).visibility === "visible" &&
    !e.closest("[hidden],[inert]");
  const only = (selector, e) => {
    const found = document.querySelectorAll(selector);
    return found.length === 1 && found[0] === e;
  };
  const selectorOf = (e) => {
    if (e.id && only(`#${CSS.escape(e.id)}`, e)) return `#${CSS.escape(e.id)}`;
    const name = e.getAttribute("name");
    const named = name && `${e.localName}[name="${CSS.escape(name)}"]`;
    if (named && only(named, e)) return named;
    const path = [];
    for (let n = e; n && n !== document.documentElement; n = n.parentElement) {
      if (n !== e && n.id && only(`#${CSS.escape(n.id)}`, n)) {
        path.unshift(`#${CSS.escape(n.id)}`);
        break;
      }
      const same = Array.from(n.parentElement?.children ?? []).filter(
        (x) => x.localName === n.localName,
      );
      path.unshift(`${n.localName}:nth-of-type(${same.indexOf(n) + 1})`);
    }
    return path.join(">");
  };
  const labelOf = (e) =>
    (
      e.getAttribute("aria-label") ||
      Array.from(e.labels || [], (l) => l.textContent).join(" ") ||
      e.placeholder ||
      e.name ||
      e.id ||
      ""
    )
      .trim()
      .replace(/\s+/g, " ")
      .slice(0, 80);
  const kindOf = (e, label) => {
    const hint = (e.autocomplete || "").toLowerCase();
    if (hint.includes("one-time-code")) return "code";
    if (/\bcc-(number|csc|exp)/.test(hint)) return "card";
    if (e.type === "password") return patterns.pin_labels.test(label) ? "other" : "password";
    if (patterns.code_labels.test(label)) return "code";
    if (patterns.card_labels.test(label)) return "card";
    if (patterns.identity_labels.test(label)) return "other";
    return null;
  };
  const inputs = Array.from(document.querySelectorAll("input")).filter(
    (e) =>
      ["text", "tel", "password", "number"].includes(e.type) &&
      !e.readOnly &&
      !e.matches(":disabled") &&
      !e.value &&
      visible(e),
  );
  const fields = [];
  const used = new Set();
  for (const e of inputs) {
    if (used.has(e) || fields.length === 12) continue;
    if (e.maxLength === 1) {
      const group = inputs.slice(inputs.indexOf(e));
      const end = group.findIndex((x) => x.maxLength !== 1 || x.form !== e.form);
      const digits = end < 0 ? group : group.slice(0, end);
      if (digits.length >= 4 && digits.length <= 10) {
        for (const x of digits) used.add(x);
        fields.push({
          kind: "code",
          label: labelOf(e),
          selector: digits.map(selectorOf).join(","),
          length: digits.length,
        });
        continue;
      }
    }
    const label = labelOf(e);
    const kind = kindOf(e, label);
    if (kind) fields.push({ kind, label, selector: selectorOf(e) });
  }
  const frames = Array.from(document.querySelectorAll("iframe"))
    .filter((e) => {
      const { width, height } = e.getBoundingClientRect();
      return width >= 60 && height >= 18 && visible(e) && /^https:/.test(e.src);
    })
    .slice(0, 6)
    .map(selectorOf);
  return { ok: true, fields, frames };
}

export const privateFields = pageFn(`()=>(${privateFieldsPage})({${pagePatterns(patterns)}})`);
