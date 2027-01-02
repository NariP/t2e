import lists from "./recognition.json" with { type: "json" };
import { pagePatterns, terms } from "./recognition.mjs";
import { pageFn } from "./runtime.mjs";
const patterns = {
  risky_actions: new RegExp(
    String.raw`${lists.risky_actions.ko.join("|")}|\b(?:${lists.risky_actions.en.join("|")})\b`,
    "i",
  ),
  verification_buttons: new RegExp(`^(?:${terms("verification_buttons")})$`, "i"),
};
function loginCodePage(request, patterns) {
  const fail = { ok: false, status: "changed" };
  const key = Symbol.for("t2e.loginCode");
  if (!document[key]) {
    document[key] = {
      cards: new Map(),
      answered: new WeakMap(),
      entries: [],
      restore: [],
      textRestore: [],
    };
    const state = document[key];
    state.refresh = () => {
      if (state.textRestore.length) return;
      const body = document.body?.innerText || "";
      const inputs = Array.from(document.querySelectorAll("input,textarea"));
      state.entries = state.entries.filter(({ nodes, value }) => {
        const parts = nodes.length === 1 ? [value] : Array.from(value);
        const assigned = nodes.some((e, i) => e.isConnected && e.value === parts[i]);
        const text = value.trim().replace(/\s+/g, " ");
        return (
          assigned ||
          body.includes(value) ||
          (text && body.includes(text)) ||
          document.title.includes(value) ||
          inputs.some((e) => e.value.includes(value))
        );
      });
      if (!state.entries.length) {
        clearInterval(state.timer);
        state.timer = null;
      }
    };
    window.addEventListener("pagehide", () => {
      const state = document[key];
      state.restore = [];
      state.textRestore = [];
      state.cards.clear();
      state.answered = new WeakMap();
      clearInterval(state.timer);
      state.timer = null;
      for (const { nodes, value } of state.entries) {
        const parts = nodes.length === 1 ? [value] : Array.from(value);
        nodes.forEach((input, i) => {
          if (input.value === parts[i]) input.value = "";
        });
      }
      state.entries = [];
    });
  }
  const state = document[key];
  const { ticket, action } = request;
  const visible = (e) =>
    e.getClientRects().length > 0 &&
    getComputedStyle(e).visibility === "visible" &&
    !e.closest("[hidden],[inert]");
  if (action === "code_guard" || action === "code_screen") {
    state.refresh();
    if (action === "code_screen") {
      const protect = (e) => {
        state.restore.push([
          e,
          e.style.getPropertyValue("-webkit-text-security"),
          e.style.getPropertyPriority("-webkit-text-security"),
        ]);
        e.style.setProperty("-webkit-text-security", "disc", "important");
      };
      for (const e of document.querySelectorAll("input,textarea")) {
        if (state.entries.some(({ nodes, value }) => nodes.includes(e) || e.value.includes(value)))
          protect(e);
      }
      const masks = state.entries
        .flatMap(({ value }) => [value, value.trim()])
        .filter(Boolean)
        .sort((a, b) => b.length - a.length);
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const masked = masks.reduce(
          (s, pattern) => s.replaceAll(pattern, "•".repeat(Array.from(pattern).length)),
          n.data,
        );
        if (masked !== n.data && visible(n.parentElement)) {
          state.textRestore.push([n, n.data, masked]);
          n.data = masked;
        }
      }
    }
    return state.entries.map((entry) => entry.id);
  }
  if (action === "code_restore") {
    for (const [e, value, priority] of state.restore.reverse())
      e.style.setProperty("-webkit-text-security", value, priority);
    state.restore = [];
    for (const [node, original, masked] of state.textRestore.reverse()) {
      if (node.data === masked) node.data = original;
    }
    state.textRestore = [];
    return true;
  }
  const embedded = window !== window.top;
  const here = embedded ? request.frame === location.origin : !request.frame;
  if (!ticket || !here || location.protocol !== "https:") return fail;
  const prior = state.cards.get(ticket);
  state.cards.delete(ticket);
  if (action === "code_cancel") return { ok: true, status: "cancelled" };
  const preparing = action === "code_prepare";
  if (!preparing && (!prior || prior.href !== location.href || Date.now() >= prior.until))
    return fail;
  const kind = preparing ? (request.kind ?? "code") : prior.kind;
  const specs = preparing
    ? (request.fields ?? [{ selector: request.selector, length: request.length }])
    : prior.specs;
  if (!specs.length || specs.length > 20) return fail;
  const groups = [];
  const seen = new Set();
  const label = (e) => {
    const refs = (e.getAttribute("aria-labelledby") || "")
      .split(/\s+/)
      .map((id) => document.getElementById(id)?.textContent)
      .join(" ")
      .trim();
    return (
      refs ||
      e.getAttribute("aria-label") ||
      Array.from(e.labels || [], (l) => l.textContent)
        .join(" ")
        .trim() ||
      e.placeholder ||
      e.name ||
      e.id ||
      e.autocomplete ||
      e.type
    )
      .trim()
      .slice(0, 160);
  };
  const eligible = (e) =>
    e instanceof HTMLInputElement &&
    ["text", "tel", "password", "number", "email", "search", "url"].includes(e.type) &&
    !e.readOnly &&
    !e.matches(":disabled") &&
    visible(e);
  for (const spec of specs) {
    if (spec.frame) return { ok: true, status: "iframe" };
    let nodes;
    try {
      nodes = Array.from(
        document.querySelectorAll(spec.selector || 'input[autocomplete="one-time-code"]'),
      );
    } catch {
      return fail;
    }
    if (
      (!nodes.length || nodes.some((e) => e.tagName === "IFRAME")) &&
      document.querySelector("iframe")
    )
      return { ok: true, status: "iframe" };
    if (!nodes.length || nodes.length > 200) return fail;
    const form = nodes[0].form;
    if (form && new URL(form.action || location.href).origin !== location.origin) return fail;
    const split = nodes.length > 1;
    for (const e of nodes) {
      if (!eligible(e) || e.form !== form || seen.has(e) || (split && e.maxLength !== 1))
        return fail;
      if (e.value && !state.entries.some((g) => g.nodes.includes(e))) return fail;
      seen.add(e);
    }
    const first = nodes[0];
    const length = split ? nodes.length : spec.length;
    if (spec.length && length !== spec.length) return fail;
    if (!split && length && first.maxLength > 0 && length > first.maxLength) return fail;
    const names = nodes.map(label);
    const signature = JSON.stringify([
      form?.action,
      names,
      nodes.map((e) => [e.type, e.id, e.name, e.maxLength, e.autocomplete]),
    ]);
    const password = nodes.some(
      (e) => e.type === "password" || e.autocomplete === "current-password",
    );
    groups.push({
      nodes,
      form,
      signature,
      field: { label: [...new Set(names)].join(" · ").slice(0, 160), length, password },
    });
  }
  if (preparing) {
    for (const [id, c] of state.cards) if (c.until <= Date.now()) state.cards.delete(id);
    state.cards.set(ticket, {
      groups,
      specs,
      kind,
      href: location.href,
      until: Date.now() + Math.min(request.ttl || 300, 900) * 1000,
    });
    return {
      ok: true,
      status: "ready",
      address: location.origin,
      fields: groups.map((g) => g.field),
      length: groups[0].field.length,
    };
  }
  const values = request.values ?? [request.code];
  if (action !== "code_fill" || values.length !== groups.length) return fail;
  for (const [i, { nodes, form, signature, field }] of groups.entries()) {
    const old = prior.groups[i];
    if (
      form !== old.form ||
      signature !== old.signature ||
      nodes.some((e, j) => e !== old.nodes[j])
    )
      return fail;
    const v = values[i];
    if (typeof v !== "string" || !v || [...v].length > 200 || /[\r\n]/.test(v)) return fail;
    if (field.length && [...v].length !== field.length) return fail;
    if (nodes.length === 1 && nodes[0].maxLength > 0 && v.length > nodes[0].maxLength) return fail;
    if (nodes.some((e) => e.type === "number") && !/^\d+$/.test(v)) return fail;
  }
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
  const last = groups.at(-1).nodes.at(-1);
  const form = last.form;
  let submitted = false;
  const mark = () => {
    submitted = true;
  };
  form?.addEventListener("submit", mark, true);
  const assigned = new Map();
  for (const [i, { nodes }] of groups.entries()) {
    const value = values[i];
    state.entries.push({ nodes, value, id: `${ticket}:${request.ids?.[i] ?? i}` });
    state.timer ??= setInterval(state.refresh, 2000);
    const chars = [...value];
    for (const [j, e] of nodes.entries()) {
      if (!eligible(e) || location.href !== prior.href) return fail;
      e.style.setProperty("-webkit-text-security", "disc", "important");
      if (!e.autocomplete) e.autocomplete = "off";
      const part = nodes.length > 1 ? chars[j] : value;
      assigned.set(e, part);
      set.call(e, part);
      if (e.autocomplete === "one-time-code") state.answered.set(e, location.href);
    }
  }
  for (const e of assigned.keys()) {
    if (!e.isConnected) continue;
    e.dispatchEvent(new Event("input", { bubbles: true }));
    if (e.isConnected) e.dispatchEvent(new Event("change", { bubbles: true }));
  }
  if (kind === "code") {
    const region = form || last.parentElement;
    const current = () =>
      location.href === prior.href && last.isConnected && last.value === assigned.get(last);
    const clean = () => {
      form?.removeEventListener("submit", mark, true);
      for (const [e, v] of assigned)
        if (e.isConnected && e.value === v) {
          set.call(e, "");
          e.dispatchEvent(new Event("input", { bubbles: true }));
        }
    };
    const confirm = () => {
      if (
        !current() ||
        submitted ||
        (form && new URL(form.action || location.href).origin !== location.origin)
      )
        return;
      const text = region?.innerText || "";
      if (patterns.risky_actions.test(text) || region?.querySelector('[autocomplete^="cc-"]'))
        return;
      const buttons = Array.from(
        region?.querySelectorAll("button,input[type=submit],[role=button]") || [],
      ).filter(visible);
      const matches = buttons.filter((e) =>
        patterns.verification_buttons.test(
          (e.innerText || e.value || e.getAttribute("aria-label") || "").trim(),
        ),
      );
      if (matches.length === 1) {
        const button = matches[0];
        if (
          button.matches(":disabled,[aria-disabled=true]") ||
          button.form !== form ||
          button.hasAttribute("formaction")
        )
          return;
        submitted = true;
        button.click();
      } else if (!buttons.length && form) {
        const event = new KeyboardEvent("keydown", {
          key: "Enter",
          code: "Enter",
          bubbles: true,
          cancelable: true,
        });
        if (
          last.dispatchEvent(event) &&
          !submitted &&
          current() &&
          !form.querySelector("button,input[type=submit]")
        )
          form.requestSubmit();
        submitted = true;
      }
    };
    const timer = setInterval(() => {
      if (!current() || submitted) clearInterval(timer);
      else confirm();
    }, 100);
    setTimeout(() => {
      clearInterval(timer);
      if (submitted) clean();
      else form?.removeEventListener("submit", mark, true);
    }, 4000);
  } else form?.removeEventListener("submit", mark, true);
  return { ok: true, status: "filled" };
}

export const loginCode = pageFn(
  `(request)=>(${loginCodePage})(request, {${pagePatterns(patterns)}})`,
);
