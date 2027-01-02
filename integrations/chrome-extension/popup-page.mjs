import identity from "./identity.mjs";
import { documentFor, readDocument, record } from "./procedure.mjs";
import { PROTOCOL } from "./protocol.mjs";
import { applyTab, inspectTab } from "./selected-tab.mjs";
const historyKey = "t2e-page-reviews";
export function pageControls(api, doc, paired) {
  const message = (key, ...values) => api.i18n.getMessage(key, values);
  const stepLabels = {
    inspect: message("review"),
    scroll: message("scroll"),
    search: message("search"),
    navigate: message("navigate"),
    button: message("click"),
    chooseFile: message("attach"),
    publish: message("publish"),
  };
  const pageErrors = new Map([
    ["Open an HTTPS tab first.", message("https")],
    ["Review this tab again.", message("reviewAgain")],
    ["Allow page actions for this selected tab.", message("permission")],
    ["Resume this paired profile.", message("resumePaired")],
    ["The selected tab changed. Review it again.", message("tabChanged")],
    ["Select a reviewed same-site link.", message("link")],
    ["Select an available action.", message("action")],
    ["Choose a reviewed browser procedure.", message("procedure")],
    ["This procedure belongs to another origin or version.", message("version")],
  ]);

  const box = doc.getElementById("page-actions");
  const toggle = doc.getElementById("inspect");
  const notice = doc.getElementById("error");
  class PageError extends Error {}
  function showError(error) {
    notice.dataset.error = "";
    const fallback = message("fallback");
    notice.textContent =
      error instanceof PageError ? error.message : (pageErrors.get(error.message) ?? fallback);
  }
  let steps = [];
  let scope = "";
  async function binding() {
    const { token } = await api.storage.local.get("token");
    if (!token) throw new PageError(message("pairChrome"));
    const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
    return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");
  }
  const stored = async (owner) => {
    const all = (await api.storage.local.get(historyKey))[historyKey] || [];
    return all.filter((v) => v.owner === owner);
  };
  async function remember(owner, org, data) {
    if ((await binding()) !== owner) throw new PageError(message("profileChanged"));
    const all = await stored(owner);
    const old = all.find((item) => item.origin === org) || {};
    await api.storage.local.set({
      [historyKey]: [
        { ...old, ...data, origin: org, owner },
        ...all.filter((item) => item.origin !== org),
      ].slice(0, 24),
    });
  }
  function button(label, job) {
    const el = doc.createElement("button");
    el.textContent = label;
    el.onclick = async () => {
      el.disabled = true;
      notice.removeAttribute("data-error");
      notice.textContent = "";
      try {
        await job();
      } catch (e) {
        showError(e);
      } finally {
        el.disabled = false;
      }
    };
    box.append(el);
    return el;
  }
  toggle.onclick = async () => {
    notice.removeAttribute("data-error");
    notice.textContent = "";
    box.replaceChildren();
    try {
      const owner = await binding();
      const review = await inspectTab(api, paired);
      const origin = new URL(review.url).origin;
      if (owner + origin !== scope) {
        scope = owner + origin;
        steps = [];
      }
      steps = [...steps, "inspect"].slice(-24);
      let latest = { step: "inspect", state: "completed" };
      const key = `t2e-review-${review.id}`;
      const grant = (await api.storage.session?.get(key))?.[key];
      if (grant?.origin === origin)
        button(message("shareStep"), async () => {
          if ((await binding()) !== owner || !(await paired()))
            throw new PageError(message("connectionChanged"));
          const [tab] = await api.tabs.query({ active: true, currentWindow: true });
          if (tab?.id !== review.id || tab.url !== review.url)
            throw new PageError(message("reviewAgain"));
          const { token } = await api.storage.local.get("token");
          const ack = await api.runtime.sendNativeMessage(identity.host, {
            protocol: PROTOCOL,
            action: "shareReview",
            token,
            grant: grant.grant,
            ...latest,
          });
          if (!ack?.ok) throw new PageError(message("expiredGrant"));
          notice.textContent = message("result");
        });
      const p = doc.createElement("p");
      p.textContent = [review.page.title, review.page.heading].filter(Boolean).join(" · ");
      box.append(p);
      const apply = async (action) => {
        if ((await binding()) !== owner || !(await paired()))
          throw new PageError(message("profileUnavailable"));
        if (action.kind === "publish")
          await remember(owner, origin, { receipt: { at: Date.now(), state: "uncertain" } });
        const response = await applyTab(api, review, action);
        latest = {
          step: action.kind,
          state: action.kind === "publish" ? "dispatched" : "completed",
        };
        steps = [...steps, action.kind].slice(-24);
        if (action.kind === "navigate") box.replaceChildren();
        if (action.kind === "chooseFile")
          notice.textContent = response.needsPageClick
            ? message("clickInput")
            : message("chooseAgain");
        if (action.kind === "publish") {
          await remember(owner, origin, { receipt: { at: Date.now(), state: "dispatched" } });
          notice.textContent = message("sent");
        }
      };
      button(message("up"), () => apply({ kind: "scroll", direction: "up" }));
      button(message("down"), () => apply({ kind: "scroll", direction: "down" }));
      if (review.page.search) {
        const input = doc.createElement("input");
        input.maxLength = 256;
        input.setAttribute("aria-label", message("query"));
        box.append(input);
        button(message("search"), () => apply({ kind: "search", text: input.value }));
      }
      for (const label of review.page.buttons || [])
        button(label, () => apply({ kind: "button", label }));
      if (review.page.upload) button(message("chooseFile"), () => apply({ kind: "chooseFile" }));
      if (review.page.publish) {
        const pub = review.page.publish;
        const reviewButton = button(message("reviewPost"), async () => {
          notice.textContent = message("publishQuestion", String(pub.count), pub.destination);
          if (box.querySelector("[data-publish]")) return;
          const confirm = button(message("confirmPost"), async () => {
            await apply({ kind: "publish", ticket: pub.ticket });
            confirm.remove();
          });
          confirm.dataset.publish = "true";
          reviewButton.after(confirm);
          confirm.scrollIntoView?.({ block: "nearest" });
        });
      }
      for (const link of review.page.links)
        button(link.label, () => apply({ kind: "navigate", url: link.url }));
      button(message("saveSteps"), async () => {
        const doc = documentFor("t2e-browser-procedure", record(origin, steps));
        await remember(owner, origin, { skill: doc });
        notice.textContent = message("saved");
      });
      const history = (await stored(owner)).find((v) => v.origin === origin);
      if (history?.receipt) {
        const note = doc.createElement("p");
        const state =
          history.receipt.state === "dispatched" ? message("dispatched") : message("uncertain");
        note.textContent = message(
          "previous",
          state,
          new Date(history.receipt.at).toLocaleString(api.i18n.getUILanguage()),
        );
        box.append(note);
      }
      if (history?.skill) {
        button(message("history"), async () => {
          const p = readDocument(history.skill, origin);
          notice.textContent = p.steps.map((step) => stepLabels[step]).join(" → ");
        });
        button(message("download"), async () => {
          const blob = new Blob([history.skill], { type: "text/markdown" });
          const link = doc.createElement("a");
          link.href = URL.createObjectURL(blob);
          link.download = "SKILL.md";
          link.click();
          setTimeout(() => URL.revokeObjectURL(link.href), 1000);
        });
      }
    } catch (e) {
      showError(e);
    }
  };
  return (enabled) => {
    toggle.disabled = !enabled;
    if (!enabled) box.replaceChildren();
  };
}
