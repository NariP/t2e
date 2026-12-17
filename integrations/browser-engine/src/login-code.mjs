export function loginCode(request) {
  const fail = { ok: false, status: "changed" };
  const key = Symbol.for("t2e.loginCode");
  if (!document[key]) document[key] = { cards: new Map(), filled: new WeakSet() };
  const { cards, filled } = document[key];
  if (request.action === "code_guard") {
    for (const e of document.querySelectorAll("input"))
      if (e.value && (filled.has(e) || e.autocomplete === "one-time-code")) return true;
    return false;
  }
  const { ticket, action } = request;
  if (!ticket || window !== window.top || location.protocol !== "https:") return fail;
  const prior = cards.get(ticket);
  cards.delete(ticket);
  if (action === "code_cancel") return { ok: true, status: "cancelled" };
  const preparing = action === "code_prepare";
  if (!preparing && (!prior || prior.href !== location.href || Date.now() >= prior.until))
    return fail;
  const selector = preparing ? request.selector : prior.selector;
  let fields;
  try {
    fields = [...document.querySelectorAll(selector || 'input[autocomplete="one-time-code"]')];
  } catch {
    return fail;
  }
  if (!fields.length || fields.length > 12) return fail;
  const first = fields[0];
  const form = first.form;
  if (form && new URL(form.action || location.href).origin !== location.origin) return fail;
  const disallowed =
    /password|passcode reset|recovery|backup code|credit|debit|card number|cvc|cvv|payment|purchase|transfer|withdraw|transaction|비밀번호|복구|백업|카드번호|카드 번호|송금|출금|이체|결제|구매/i;
  const purpose =
    /one-time-code|\botp\b|verification code|login code|authentication code|sign[ -]?in code|인증\s*번호|인증\s*코드|일회용/i;
  const region = form || first.closest("dialog,[role=dialog],fieldset") || first.parentElement;
  const prompt = region?.innerText || "";
  if (disallowed.test(prompt)) return fail;
  const labels = fields.map((e) =>
    [
      e.type,
      e.id,
      e.name,
      e.autocomplete,
      e.placeholder,
      e.getAttribute("aria-label"),
      ...[...(e.labels || [])].map((l) => l.innerText),
    ].join(" "),
  );
  if (
    !purpose.test(`${labels.join(" ")} ${prompt}`) ||
    labels.some((label) => disallowed.test(label))
  )
    return fail;
  const eligible = (e) =>
    e instanceof HTMLInputElement &&
    ["text", "tel", "number"].includes(e.type) &&
    !e.autocomplete.startsWith("cc-") &&
    !e.readOnly &&
    !e.disabled &&
    !e.value &&
    !e.closest("[inert],[hidden]") &&
    e.form === form &&
    region.contains(e) &&
    e.getClientRects().length > 0 &&
    getComputedStyle(e).visibility === "visible";
  if (!fields.every(eligible)) return fail;
  const split = fields.length > 1;
  if (split && (fields.length < 4 || fields.some((e) => e.maxLength !== 1))) return fail;
  if (!split && first.maxLength > 0 && first.maxLength < 4) return fail;
  let length = request.length;
  if (split) length = fields.length;
  else if (
    !length &&
    first.minLength === first.maxLength &&
    first.maxLength >= 4 &&
    first.maxLength <= 12
  )
    length = first.maxLength;
  const signature = JSON.stringify([labels, form?.action, fields.map((e) => e.maxLength)]);
  if (preparing) {
    if (
      request.length &&
      (request.length !== length ||
        (!split && first.maxLength > 0 && request.length > first.maxLength))
    )
      return fail;
    for (const [id, card] of cards) if (card.until <= Date.now()) cards.delete(id);
    cards.set(ticket, {
      fields,
      selector,
      href: location.href,
      signature,
      form,
      length,
      until: Date.now() + Math.min(request.ttl || 300, 900) * 1000,
    });
    return { ok: true, status: "ready", address: location.origin, length };
  }
  if (
    action !== "code_fill" ||
    signature !== prior.signature ||
    form !== prior.form ||
    fields.some((e, i) => e !== prior.fields[i])
  )
    return fail;
  const code = request.code;
  if (
    typeof code !== "string" ||
    !/^[a-zA-Z0-9]{4,12}$/.test(code) ||
    (prior.length && code.length !== prior.length)
  )
    return fail;
  if (!split && first.maxLength > 0 && code.length > first.maxLength) return fail;
  if (fields.some((e) => e.type === "number") && !/^\d+$/.test(code)) return fail;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
  for (const [index, e] of fields.entries()) {
    if (!eligible(e) || location.href !== prior.href) return fail;
    e.style.setProperty("-webkit-text-security", "disc", "important");
    e.autocomplete = "one-time-code";
    filled.add(e);
    setter.call(e, split ? code[index] : code);
    e.dispatchEvent(new Event("input", { bubbles: true }));
    if (e.isConnected) e.dispatchEvent(new Event("change", { bubbles: true }));
  }
  return { ok: true, status: "filled" };
}
