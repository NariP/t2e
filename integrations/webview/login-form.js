(call) => {
  const fail = { ok: false };
  if (window !== window.top || location.protocol !== "https:" || location.href !== call.url)
    return fail;
  const visible = (field) =>
    field.isConnected &&
    !field.disabled &&
    !field.readOnly &&
    !field.closest("[hidden],[inert]") &&
    field.getClientRects().length > 0 &&
    getComputedStyle(field).visibility !== "hidden";
  const local = (form) =>
    (!form.target || form.target === "_self") &&
    new URL(form.action || location.href, location.href).origin === location.origin;
  const matches = [];
  for (const form of document.forms) {
    if (!local(form)) continue;
    const fields = Array.from(form.elements).filter(
      (el) => el instanceof HTMLInputElement && el.form === form,
    );
    if (fields.some((el) => /new-password|one-time-code|cc-/i.test(el.autocomplete))) continue;
    const passwords = fields.filter((el) => el.type === "password");
    const names = fields.filter(
      (el) =>
        ["text", "email", "tel"].includes(el.type) &&
        (["username", "email"].includes(el.autocomplete) ||
          (!el.autocomplete &&
            (el.type === "email" ||
              /^(login|email|username|identifier|account)$/i.test(el.name || el.id)))),
    );
    if (passwords.length > 1 || names.length > 1 || !(names.length || passwords.length)) continue;
    if (passwords.length && passwords[0].autocomplete !== "current-password") continue;
    if (![...names, ...passwords].every(visible)) continue;
    matches.push({ form, name: names[0], pass: passwords[0] });
  }
  if (matches.length !== 1) return fail;
  const { form, name, pass } = matches[0];
  const started = performance.timeOrigin;
  if (call.kind === "review") return { ok: true, started, username: !!name, password: !!pass };
  if (
    call.kind !== "fill" ||
    call.started !== started ||
    pass?.value ||
    (name?.value && name.value !== call.username) ||
    (name && !call.username) ||
    (pass && !call.password)
  )
    return fail;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
  for (const [field, value] of [
    [name, call.username],
    [pass, call.password],
  ]) {
    if (!field) continue;
    if (location.href !== call.url || field.form !== form || !local(form) || !visible(field))
      return fail;
    if (
      field === pass &&
      (pass.type !== "password" || pass.autocomplete !== "current-password" || pass.value)
    )
      return fail;
    setter.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
    field.dispatchEvent(new Event("change", { bubbles: true }));
  }
  return { ok: true };
};
