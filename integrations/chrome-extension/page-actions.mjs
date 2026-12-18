export function selectedPage(call) {
  const fail = { ok: false };
  if (window !== window.top || location.protocol !== "https:" || location.href !== call.url)
    return fail;
  const visible = (el) =>
    !el.closest("[hidden],[inert]") &&
    el.getClientRects().length > 0 &&
    getComputedStyle(el).visibility !== "hidden";
  const started = performance.timeOrigin;
  const candidates = Array.from(document.querySelectorAll('input[type="search"]'))
    .slice(0, 8)
    .filter((input) => {
      if (input.disabled || input.readOnly || !visible(input) || input.autocomplete === "username")
        return false;
      const form = input.form;
      if (!form) return true;
      return (
        form.method.toLowerCase() === "get" &&
        new URL(form.action || location.href).origin === location.origin &&
        !form.querySelector('input[type="password"]')
      );
    });
  const actions = Array.from(document.querySelectorAll('button[type="button"]'))
    .slice(0, 64)
    .map((button) => ({ button, label: button.textContent.trim() }))
    .filter(
      ({ button, label }) =>
        visible(button) &&
        !button.disabled &&
        ["Show details", "Next", "More details", "자세히", "다음"].includes(label),
    );
  const forms = [];
  for (const form of Array.from(document.forms).slice(0, 40)) {
    const destination = new URL(form.action || location.href);
    if (
      form.method.toLowerCase() !== "post" ||
      destination.origin !== location.origin ||
      destination.search ||
      destination.hash ||
      (form.target && form.target !== "_self") ||
      form.querySelector(
        'input[type="password"],[autocomplete*="cc-"],[autocomplete="one-time-code"]',
      )
    )
      continue;
    const file = Array.from(form.elements).filter(
      (el) => el instanceof HTMLInputElement && el.type === "file" && visible(el) && !el.disabled,
    );
    const submit = Array.from(form.elements).filter(
      (el) =>
        el instanceof HTMLButtonElement &&
        el.type === "submit" &&
        !el.disabled &&
        visible(el) &&
        !el.hasAttribute("formaction") &&
        !el.hasAttribute("formtarget") &&
        !el.hasAttribute("formmethod") &&
        ["Publish", "Post", "게시"].includes(el.textContent.trim()),
    );
    if (file.length === 1 && submit.length === 1)
      forms.push({ form, file: file[0], submit: submit[0], dest: destination.href });
  }
  const form = forms.length === 1 ? forms[0] : null;
  const key = Symbol.for("t2e.reviewed.attachment.submission");
  function reviewedLinks() {
    const links = [];
    for (const a of Array.from(document.querySelectorAll("a[href]")).slice(0, 160)) {
      if (!visible(a) || a.hasAttribute("download")) continue;
      try {
        const u = new URL(a.href);
        const label = (a.textContent || "").trim().slice(0, 120);
        if (
          u.origin !== location.origin ||
          u.username ||
          u.password ||
          u.href.length > 1024 ||
          !label
        )
          continue;
        links.push({ url: u.href, label });
        if (links.length === 16) break;
      } catch {}
    }
    return links;
  }
  if (call.kind === "inspect") {
    const codes = Array.from(
      document.querySelectorAll('input[autocomplete="one-time-code"]'),
    ).filter(visible);
    const entries = document[Symbol.for("t2e.loginCode")]?.entries ?? [];
    const hide = (text) =>
      entries.reduce((s, { value }) => {
        const hidden = s.replaceAll(value, "[REDACTED]");
        return value.trim() ? hidden.replaceAll(value.trim(), "[REDACTED]") : hidden;
      }, text);
    const links = reviewedLinks();
    let publish = null;
    delete window[key];
    if (form && form.file.files.length > 0 && form.file.files.length <= 10) {
      const ticket = crypto.randomUUID();
      const files = Array.from(form.file.files);
      window[key] = {
        ticket,
        dest: form.dest,
        file: form.file,
        button: form.submit,
        files,
        expires: Date.now() + 120000,
      };
      publish = { ticket, destination: form.dest, count: files.length };
    }
    return {
      ok: true,
      started,
      loginCode: codes.length > 0,
      title: hide(document.title).slice(0, 160),
      heading: hide(
        Array.from(document.querySelectorAll("h1")).slice(0, 12).find(visible)?.textContent || "",
      )
        .trim()
        .slice(0, 160),
      links: links.filter((link) => hide(JSON.stringify(link)) === JSON.stringify(link)),
      buttons: actions
        .map((item) => hide(item.label))
        .filter((label, i, all) => all.indexOf(label) === i && all.lastIndexOf(label) === i),
      upload: !!form,
      publish,
      search: candidates.length === 1,
    };
  }
  if (call.started !== started) return fail;
  if (call.kind === "link") {
    const link = reviewedLinks().find((item) => item.url === call.target);
    return link ? { ok: true, href: link.url } : fail;
  }
  if (call.kind === "button") {
    const found = actions.filter((item) => item.label === call.label);
    if (found.length !== 1) return fail;
    found[0].button.click();
    return { ok: true };
  }
  if (call.kind === "chooseFile" && form) {
    form.file.scrollIntoView?.({ block: "center" });
    form.file.focus();
    try {
      if (typeof form.file.showPicker !== "function") return { ok: true, needsPageClick: true };
      form.file.showPicker();
      return { ok: true };
    } catch {
      return { ok: true, needsPageClick: true };
    }
  }
  if (call.kind === "publish") {
    const grant = window[key];
    delete window[key];
    if (
      !form ||
      !grant ||
      grant.ticket !== call.ticket ||
      grant.expires <= Date.now() ||
      grant.file !== form.file ||
      grant.button !== form.submit ||
      grant.dest !== form.dest
    )
      return fail;
    const current = Array.from(form.file.files);
    if (
      current.length !== grant.files.length ||
      current.some((file, i) => file !== grant.files[i]) ||
      !form.form.checkValidity()
    )
      return fail;
    form.form.requestSubmit(form.submit);
    return { ok: true, submitted: true };
  }
  if (call.kind === "scroll" && ["up", "down"].includes(call.direction)) {
    window.scrollBy(
      0,
      (call.direction === "down" ? 1 : -1) * Math.min(800, Math.max(120, window.innerHeight * 0.8)),
    );
    return { ok: true };
  }
  if (
    call.kind === "search" &&
    candidates.length === 1 &&
    typeof call.text === "string" &&
    call.text.length <= 256 &&
    !candidates[0].value
  ) {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(
      candidates[0],
      call.text,
    );
    candidates[0].dispatchEvent(new Event("input", { bubbles: true }));
    return { ok: true };
  }
  return fail;
}
