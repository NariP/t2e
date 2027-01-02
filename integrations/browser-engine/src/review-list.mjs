export async function inspectReview(guard, args, shows, countUnits) {
  const { selector, scope, expected, selectedCount, reviewedToEnd } = args;
  const button = document.querySelector(selector);
  const boundary = button?.closest("form,dialog,[role=dialog],[role=alertdialog]");
  const root = scope ? document.querySelector(scope) : boundary || document.body;
  if (!root?.contains(button) || (scope && document.querySelectorAll(scope).length !== 1))
    return { error: "Scope must contain this button. Call snapshot and choose its review region." };
  const clean = (text) =>
    String(text ?? "")
      .replace(/\s+/g, " ")
      .trim();
  const visible = (e) =>
    e.getClientRects().length > 0 && getComputedStyle(e).visibility !== "hidden";
  const boxes = "input[type=checkbox],[role=checkbox]";
  const rows = "[role=row],[role=listitem],tr,li,[data-row-id],[data-item-id],[data-id]";
  const on = (e) => e.checked === true || e.getAttribute("aria-checked") === "true";
  const inside = boundary ?? root;
  function readItems() {
    if (!boundary) return [];
    return [...inside.querySelectorAll(boxes)]
      .filter(visible)
      .filter(
        (e) =>
          !e.closest("th,[role=columnheader],[role=switch]") &&
          !e.indeterminate &&
          e.getAttribute("aria-checked") !== "mixed",
      )
      .map((box) => {
        const row = box.closest(rows) || box.labels?.[0] || box.closest("label");
        const label = clean(row?.innerText || box.getAttribute("aria-label"));
        const id =
          row?.dataset.itemId ||
          row?.dataset.rowId ||
          row?.dataset.id ||
          row?.id ||
          box.id ||
          box.getAttribute("value");
        const key = JSON.stringify([id || row?.getAttribute("aria-rowindex"), label]);
        return { id, key, label, box, on: on(box), text: label, fields: [] };
      });
  }
  const grids = [
    ...inside.querySelectorAll(
      "[aria-rowcount],[role=grid],[role=listbox],[role=list],table,ul,ol",
    ),
  ];
  const containers = new Set();
  for (const item of [...grids, ...readItems().map((i) => i.box)]) {
    for (let e = item; e && inside.contains(e); e = e.parentElement) {
      if (
        e.scrollHeight > e.clientHeight &&
        e.clientHeight > 0 &&
        /auto|scroll/.test(getComputedStyle(e).overflowY)
      ) {
        containers.add(e);
        break;
      }
    }
  }
  const pause = () => new Promise((resolve) => setTimeout(resolve, 40));
  const painted = () =>
    new Promise((resolve) => {
      const cap = setTimeout(() => resolve(false), 2000);
      requestAnimationFrame(() => {
        clearTimeout(cap);
        resolve(true);
      });
    });
  const start = Date.now();
  async function walk(visit) {
    visit(readItems());
    for (const container of containers) {
      const saved = container.scrollTop;
      try {
        let pos = 0;
        for (;;) {
          if (Date.now() - start > 15000 || !container.isConnected) return false;
          container.scrollTo({ top: pos, behavior: "instant" });
          if (!(await painted())) return false;
          await pause();
          visit(readItems());
          if (container.scrollTop + container.clientHeight >= container.scrollHeight - 1) break;
          if (container.scrollTop < pos - 1) return false;
          pos = container.scrollTop + Math.max(1, Math.floor(container.clientHeight * 0.9));
        }
      } finally {
        container.scrollTo({ top: saved, behavior: "instant" });
        await painted();
        await pause();
      }
    }
    return true;
  }
  const observed = new Map();
  let duplicate = false;
  function collect(items) {
    if (new Set(items.map((i) => i.key)).size !== items.length) duplicate = true;
    for (const item of items) observed.set(item.key, item);
  }
  const incomplete =
    "The list could not be read through the end. Call snapshot and narrow the review.";
  if (!(await walk(collect))) return { error: incomplete };
  const all = [...observed.values()];
  const hidden = grids.some((grid) => {
    const want = Number(grid.getAttribute("aria-rowcount"));
    return want < 0 || want > Math.max(all.length, grid.querySelectorAll(rows).length);
  });
  const countSuffix = new RegExp(
    String.raw`(?:[（(]\s*|\s+)(\d+)\s*(?:${countUnits})?\s*[）)]?$`,
    "u",
  );
  const count = () => {
    const label = clean(button.innerText || button.value || button.getAttribute("aria-label"));
    const match = label.match(countSuffix);
    return match ? Number(match[1]) : null;
  };
  const intended = new Set();
  const rowTexts = new Set();
  for (const text of expected) {
    const matches = all.filter((item) => shows(item, text));
    if (matches.length) rowTexts.add(text);
    if (matches.length === 1) intended.add(matches[0].key);
  }
  const repeated = new Map();
  for (const i of all) {
    if (intended.has(i.key) && !guard.sameItem(i.label, i.id))
      return {
        error: `Item ID changed for ${i.label.slice(0, 80)} to ${String(i.id).slice(0, 60)}. Call snapshot to verify the target.`,
      };
    repeated.set(i.label, (repeated.get(i.label) || 0) + 1);
  }
  if (duplicate || all.some((i) => repeated.get(i.label) > 1 && (i.on || intended.has(i.key))))
    return {
      error:
        "Multiple rows have the same name or ambiguous IDs. Call snapshot and narrow the review to one ID.",
    };
  const selected = all.filter((i) => i.on);
  function missing(items) {
    const state = {
      text: clean(root.innerText),
      fields: [...root.querySelectorAll("input,textarea,select")]
        .filter(visible)
        .filter(
          (e) =>
            !["password", "checkbox", "radio", "file", "hidden"].includes(e.type) &&
            !e.autocomplete?.includes("password"),
        )
        .map((e) => clean(e.tagName === "SELECT" ? e.selectedOptions[0]?.text : e.value))
        .filter(Boolean),
    };
    const absent = expected.filter((text) =>
      rowTexts.has(text) ? !items.some((i) => shows(i, text)) : !shows(state, text),
    );
    if (!absent.length) return "";
    return `Not shown next to this button: ${absent.join(" / ").slice(0, 95)}. Visible: ${state.text.slice(0, 140)}. Call snapshot and correct the selected item or expectedText.`;
  }
  const mismatch = missing(all);
  if (mismatch) return { error: mismatch };
  const hasCount = all.length || hidden || count() !== null || selectedCount != null;
  if (hasCount && (!Number.isSafeInteger(selectedCount) || selectedCount <= 0))
    return {
      error: `${all.length} checkboxes, ${selected.length} selected. Call publish with the intended selectedCount.`,
    };
  const extras = selected.filter((i) => !intended.has(i.key));
  const mixed = `Mixed selection: ${extras
    .map((i) => i.label || "unnamed")
    .join(", ")
    .slice(
      0,
      140,
    )}. Ask once which items to include, then call snapshot and publish with their exact names.`;
  const canSeparate =
    intended.size === selectedCount &&
    (extras.length > 0 || selected.length !== selectedCount) &&
    !hidden;
  if (canSeparate) {
    const changes = all.filter((i) => i.on !== intended.has(i.key));
    if (changes.some((i) => !i.label || i.box.matches(":disabled,[aria-disabled=true]")))
      return { error: mixed };
    const adjusted = await walk((items) => {
      for (const item of items) {
        if (
          item.box.isConnected &&
          observed.has(item.key) &&
          on(item.box) !== intended.has(item.key)
        )
          item.box.click();
      }
    });
    if (!adjusted) return { error: incomplete };
    await pause();
    observed.clear();
    if (!(await walk(collect))) return { error: incomplete };
  }
  const finalItems = [...observed.values()].filter((i) => i.on);
  const partial = hidden || (!all.length && count() !== null);
  function check(items) {
    const reason = missing(items);
    if (reason) return reason;
    if (!hasCount) return "";
    const n = count();
    const proven = n === selectedCount || reviewedToEnd === true;
    if (n !== null && n > selectedCount && !all.length)
      return `Button shows ${n} selected instead of ${selectedCount}. Mixed items: ${clean(root.innerText).slice(0, 140)}. Ask once about these items, then call snapshot.`;
    if (partial && !proven && n === null)
      return "Partial list with no button count. Call snapshot and publish with reviewedToEnd:true only after checking the end.";
    if (items.some((i) => !intended.has(i.key)) && extras.length && items.length >= selectedCount)
      return mixed;
    if (
      items.length > selectedCount ||
      (!partial && items.length !== selectedCount) ||
      (n !== null && n !== selectedCount)
    )
      return `The review has ${items.length} selected, button count ${n ?? "absent"}, expected ${selectedCount}. Call snapshot and check the selection.`;
    if (all.length && !partial && intended.size !== selectedCount) return mixed;
    return "";
  }
  const error = check(finalItems);
  if (error) return { error };
  const chosen = new Map(finalItems.map((i) => [i.key, i]));
  const current = () => {
    if (!root.contains(button) || !guard.actionMatches(button, true) || !visible(button))
      return "Button changed. Call snapshot to check the new target.";
    const items = readItems();
    const active = items.filter((i) => i.on);
    if (!containers.size || all.length === items.length)
      return (
        check(active) ||
        (active.some((i) => !chosen.has(i.key))
          ? "Selected identity changed. Call snapshot to check IDs."
          : "")
      );
    if (
      items.some((i) => i.on !== chosen.has(i.key)) ||
      active.length !== new Set(active.map((i) => i.key)).size
    )
      return "Visible selection changed. Call snapshot to check IDs.";
    return check([...chosen.values()]);
  };
  let blocked = false;
  let clicked = false;
  let reason = "";
  const listener = (event) => {
    try {
      reason = current();
      if (!reason && event.composedPath().includes(button)) clicked = true;
    } finally {
      if (!clicked) {
        blocked = true;
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    }
  };
  return {
    identities: [...rowTexts],
    arm() {
      const issue = current();
      if (!issue) window.addEventListener("click", listener, true);
      return issue;
    },
    result: () => ({ blocked, clicked, reason }),
    remove: () => window.removeEventListener("click", listener, true),
  };
}
