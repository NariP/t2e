function reviewContactForm(request, lists) {
  if (window !== window.top || location.href !== request.url || location.protocol !== "https:")
    return { ok: false };
  if (request.kind === "fill" && performance.timeOrigin !== request.revision) return { ok: false };
  const keys = new Set([
    "name",
    "organization",
    "address-level2",
    "country-name",
    "email",
    "tel",
    "street-address",
    "postal-code",
    "organization-title",
  ]);
  const names = new Map(
    Array.from(keys, (key) => {
      const { ko, en } = lists[key];
      return [key, new RegExp(`^(?:${[...ko, ...en].join("|")})$`)];
    }),
  );
  function fieldKey(el) {
    if (el.autocomplete && el.autocomplete !== "on") return el.autocomplete;
    const hints = [
      el.name,
      el.id,
      el.getAttribute("aria-label"),
      ...Array.from(el.labels ?? [], (label) => label.textContent),
    ]
      .filter(Boolean)
      .map((hint) => hint.toLowerCase().replace(/[\s_:\-*]/g, ""));
    const matches = [...names].filter(([, pattern]) => hints.some((hint) => pattern.test(hint)));
    return matches.length === 1 ? matches[0][0] : "";
  }
  const entries = [];
  const forms = [...document.forms].slice(0, 40);
  for (const [formIndex, form] of forms.entries()) {
    if (new URL(form.action || location.href, location.href).origin !== location.origin) continue;
    const inputs = [...form.querySelectorAll("input")];
    if (
      inputs.length > 100 ||
      inputs.some(
        (el) =>
          el.type === "password" ||
          /(?:one-time-code|cc-|password|username)/i.test(el.autocomplete),
      )
    )
      continue;
    for (const [inputIndex, el] of inputs.entries()) {
      const key = fieldKey(el);
      if (
        !keys.has(key) ||
        el.form !== form ||
        !(
          el.type === "text" ||
          (el.type === "email" && key === "email") ||
          (el.type === "tel" && key === "tel")
        ) ||
        el.disabled ||
        el.readOnly ||
        el.value ||
        !el.getClientRects().length ||
        el.closest("[inert],[hidden]") ||
        getComputedStyle(el).visibility !== "visible"
      )
        continue;
      entries.push({ ref: formIndex * 100 + inputIndex, key, el });
      if (entries.length === 40) break;
    }
    if (entries.length === 40) break;
  }
  const fields = entries.map(({ ref, key }) => ({ ref, key }));
  if (request.kind === "preview")
    return { ok: true, url: location.href, revision: performance.timeOrigin, fields };
  if (
    request.kind !== "fill" ||
    !Array.isArray(request.fields) ||
    !request.fields.length ||
    request.fields.length > 40
  )
    return { ok: false };
  const changes = [];
  for (const item of request.fields) {
    const entry = entries.find((e) => e.ref === item.ref && e.key === item.key);
    if (
      !entry ||
      changes.some((c) => c.el === entry.el) ||
      typeof item.value !== "string" ||
      item.value.length > 160
    )
      return { ok: false };
    changes.push({ el: entry.el, value: item.value });
  }
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
  for (const { el, value } of changes) setter.call(el, value);
  for (const { el } of changes) {
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }
  return { ok: true, filled: changes.length };
}
