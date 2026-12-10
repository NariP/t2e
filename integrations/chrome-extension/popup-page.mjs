import identity from "./identity.json" with { type: "json" };
import { documentFor, readDocument, record } from "./procedure.mjs";
import { PROTOCOL } from "./protocol.mjs";
import { applyTab, inspectTab } from "./selected-tab.mjs";
const historyKey = "t2e-page-reviews";
export function pageControls(api, doc, paired) {
  const box = doc.getElementById("page-actions");
  const toggle = doc.getElementById("inspect");
  const notice = doc.getElementById("error");
  let steps = [];
  let scope = "";
  async function binding() {
    const { token } = await api.storage.local.get("token");
    if (!token) throw Error("Pair this Chrome profile.");
    const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
    return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");
  }
  const stored = async (owner) => {
    const all = (await api.storage.local.get(historyKey))[historyKey] || [];
    return all.filter((v) => v.owner === owner);
  };
  async function remember(owner, org, data) {
    if ((await binding()) !== owner) throw Error("This profile connection changed.");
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
      try {
        await job();
      } catch (e) {
        notice.textContent = e.message;
      } finally {
        el.disabled = false;
      }
    };
    box.append(el);
    return el;
  }
  toggle.onclick = async () => {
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
        button("Share last step with conversation", async () => {
          if ((await binding()) !== owner || !(await paired()))
            throw Error("This Chrome connection changed.");
          const [tab] = await api.tabs.query({ active: true, currentWindow: true });
          if (tab?.id !== review.id || tab.url !== review.url)
            throw Error("Review this tab again.");
          const { token } = await api.storage.local.get("token");
          const ack = await api.runtime.sendNativeMessage(identity.host, {
            protocol: PROTOCOL,
            action: "shareReview",
            token,
            grant: grant.grant,
            ...latest,
          });
          if (!ack?.ok) throw Error("This review grant has expired or was used.");
          notice.textContent = "Step outcome available in the conversation.";
        });
      const p = doc.createElement("p");
      p.textContent = [review.page.title, review.page.heading].filter(Boolean).join(" · ");
      box.append(p);
      const apply = async (action) => {
        if ((await binding()) !== owner || !(await paired()))
          throw Error("This profile is disconnected or paused.");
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
            ? "Use the focused file picker, then review this tab again."
            : "Choose a file, then review this tab again.";
        if (action.kind === "publish") {
          await remember(owner, origin, { receipt: { at: Date.now(), state: "dispatched" } });
          notice.textContent = "Form submitted. Check the result on the site.";
        }
      };
      button("Scroll up", () => apply({ kind: "scroll", direction: "up" }));
      button("Scroll down", () => apply({ kind: "scroll", direction: "down" }));
      if (review.page.search) {
        const input = doc.createElement("input");
        input.maxLength = 256;
        input.setAttribute("aria-label", "Search text");
        box.append(input);
        button("Fill search field", () => apply({ kind: "search", text: input.value }));
      }
      for (const label of review.page.buttons || [])
        button(label, () => apply({ kind: "button", label }));
      if (review.page.upload)
        button("Choose attachment on page", () => apply({ kind: "chooseFile" }));
      if (review.page.publish) {
        const pub = review.page.publish;
        button("Review publication", async () => {
          notice.textContent = `Publish ${pub.count} selected file(s) to ${pub.destination}?`;
          if (!box.querySelector("[data-publish]"))
            button("Confirm publishing selected files", async () => {
              await apply({ kind: "publish", ticket: pub.ticket });
              box.querySelector("[data-publish]")?.remove();
            }).dataset.publish = "true";
        });
      }
      for (const link of review.page.links)
        button(link.label, () => apply({ kind: "navigate", url: link.url }));
      button("Save reviewed steps", async () => {
        const doc = documentFor("t2e-browser-procedure", record(origin, steps));
        await remember(owner, origin, { skill: doc });
        notice.textContent = "Saved this site's reviewed browser skill.";
      });
      const history = (await stored(owner)).find((v) => v.origin === origin);
      if (history?.receipt) {
        const note = doc.createElement("p");
        note.textContent = `Previous publication: ${history.receipt.state} · ${new Date(history.receipt.at).toLocaleString()}`;
        box.append(note);
      }
      if (history?.skill) {
        button("Use saved procedure", async () => {
          const p = readDocument(history.skill, origin);
          notice.textContent = p.steps.join(" → ");
        });
        button("Download SKILL.md", async () => {
          const blob = new Blob([history.skill], { type: "text/markdown" });
          const link = doc.createElement("a");
          link.href = URL.createObjectURL(blob);
          link.download = "SKILL.md";
          link.click();
          setTimeout(() => URL.revokeObjectURL(link.href), 1000);
        });
      }
    } catch (e) {
      notice.textContent = e.message;
    }
  };
  return (enabled) => {
    toggle.disabled = !enabled;
    if (!enabled) box.replaceChildren();
  };
}
