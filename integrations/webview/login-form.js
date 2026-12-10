(call) => {
  const fail = { ok: false };
  if (window !== window.top || location.protocol !== "https:" || location.href !== call.url)
    return fail;
  const visible = (field) =>
    !field.disabled &&
    !field.readOnly &&
    !field.closest("[hidden],[inert]") &&
    field.getClientRects().length > 0 &&
    getComputedStyle(field).visibility !== "hidden";
  const matches = [];
  for (const form of document.forms) {
    if (new URL(form.action || location.href, location.href).origin !== location.origin) continue;
    if (form.target && form.target !== "_self") continue;
    const fields = Array.from(form.elements).filter(
      (el) => el instanceof HTMLInputElement && el.form === form,
    );
    const passwords = fields.filter((el) => el.type === "password");
    const names = fields.filter(
      (el) => ["text", "email"].includes(el.type) && el.autocomplete === "username",
    );
    if (
      passwords.length !== 1 ||
      names.length !== 1 ||
      passwords[0].autocomplete !== "current-password"
    )
      continue;
    if (!visible(passwords[0]) || !visible(names[0])) continue;
    matches.push([names[0], passwords[0]]);
  }
  if (matches.length !== 1) return fail;
  const [name, pass] = matches[0];
  const started = performance.timeOrigin;
  if (call.kind === "review") return { ok: true, started };
  if (
    call.kind !== "fill" ||
    call.started !== started ||
    pass.value.length !== 0 ||
    (name.value && name.value !== call.username)
  )
    return fail;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
  setter.call(name, call.username);
  setter.call(pass, call.password);
  return { ok: true };
};
