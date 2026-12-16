import identity from "./identity.mjs";
import { documentFor, readDocument, record } from "./procedure.mjs";
import { PROTOCOL } from "./protocol.mjs";
import { applyTab, inspectTab } from "./selected-tab.mjs";
const historyKey = "t2e-page-reviews";
const stepLabels = {
  inspect: "탭 검토",
  scroll: "스크롤",
  search: "검색어 입력",
  navigate: "페이지 이동",
  button: "버튼 누르기",
  chooseFile: "첨부 파일 선택",
  publish: "게시",
};
const pageErrors = new Map([
  ["Open an HTTPS tab first.", "HTTPS 웹페이지 탭에서 열어 주세요."],
  ["Review this tab again.", "이 탭을 다시 검토해 주세요."],
  [
    "Allow page actions for this selected tab.",
    "이 탭에서 작업하려면 페이지 작업 권한을 허용해 주세요.",
  ],
  ["Resume this paired profile.", "일시정지된 프로필을 다시 연결해 주세요."],
  [
    "The selected tab changed. Review it again.",
    "선택한 탭이 바뀌었어요. 이 탭을 다시 검토해 주세요.",
  ],
  ["Select a reviewed same-site link.", "검토한 사이트 안의 링크를 선택해 주세요."],
  ["Select an available action.", "현재 사용할 수 있는 작업을 선택해 주세요."],
  ["Choose a reviewed browser procedure.", "검토한 브라우저 절차를 선택해 주세요."],
  [
    "This procedure belongs to another origin or version.",
    "다른 사이트나 버전에서 저장한 절차예요.",
  ],
]);

export function pageControls(api, doc, paired) {
  const box = doc.getElementById("page-actions");
  const toggle = doc.getElementById("inspect");
  const notice = doc.getElementById("error");
  function showError(error) {
    notice.dataset.error = "";
    const fallback = "페이지 작업을 완료하지 못했어요. 이 탭을 다시 검토해 주세요.";
    notice.textContent =
      pageErrors.get(error.message) ?? (/[가-힣]/.test(error.message) ? error.message : fallback);
  }
  let steps = [];
  let scope = "";
  async function binding() {
    const { token } = await api.storage.local.get("token");
    if (!token) throw Error("이 Chrome 프로필을 먼저 연결해 주세요.");
    const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
    return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");
  }
  const stored = async (owner) => {
    const all = (await api.storage.local.get(historyKey))[historyKey] || [];
    return all.filter((v) => v.owner === owner);
  };
  async function remember(owner, org, data) {
    if ((await binding()) !== owner)
      throw Error("프로필 연결이 바뀌었어요. 이 탭을 다시 검토해 주세요.");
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
        button("마지막 단계 결과 공유", async () => {
          if ((await binding()) !== owner || !(await paired()))
            throw Error("Chrome 연결이 바뀌었어요. 이 탭을 다시 검토해 주세요.");
          const [tab] = await api.tabs.query({ active: true, currentWindow: true });
          if (tab?.id !== review.id || tab.url !== review.url)
            throw Error("이 탭을 다시 검토해 주세요.");
          const { token } = await api.storage.local.get("token");
          const ack = await api.runtime.sendNativeMessage(identity.host, {
            protocol: PROTOCOL,
            action: "shareReview",
            token,
            grant: grant.grant,
            ...latest,
          });
          if (!ack?.ok) throw Error("공유 권한이 만료됐거나 이미 사용됐어요.");
          notice.textContent = "대화에서 실행 결과를 확인할 수 있어요.";
        });
      const p = doc.createElement("p");
      p.textContent = [review.page.title, review.page.heading].filter(Boolean).join(" · ");
      box.append(p);
      const apply = async (action) => {
        if ((await binding()) !== owner || !(await paired()))
          throw Error("프로필 연결이 해제됐거나 일시정지됐어요.");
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
            ? "페이지에서 선택된 파일 입력란을 눌러 파일을 고른 뒤 이 탭을 다시 검토해 주세요."
            : "파일을 고른 뒤 이 탭을 다시 검토해 주세요.";
        if (action.kind === "publish") {
          await remember(owner, origin, { receipt: { at: Date.now(), state: "dispatched" } });
          notice.textContent = "게시 요청을 보냈어요. 사이트에서 결과를 확인해 주세요.";
        }
      };
      button("위로 스크롤", () => apply({ kind: "scroll", direction: "up" }));
      button("아래로 스크롤", () => apply({ kind: "scroll", direction: "down" }));
      if (review.page.search) {
        const input = doc.createElement("input");
        input.maxLength = 256;
        input.setAttribute("aria-label", "검색어");
        box.append(input);
        button("검색어 입력", () => apply({ kind: "search", text: input.value }));
      }
      for (const label of review.page.buttons || [])
        button(label, () => apply({ kind: "button", label }));
      if (review.page.upload)
        button("페이지에서 첨부 파일 선택", () => apply({ kind: "chooseFile" }));
      if (review.page.publish) {
        const pub = review.page.publish;
        const reviewButton = button("게시 내용 검토", async () => {
          notice.textContent = `선택한 파일 ${pub.count}개를 ${pub.destination}에 게시할까요?`;
          if (box.querySelector("[data-publish]")) return;
          const confirm = button("선택한 파일 게시 확정", async () => {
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
      button("검토한 단계 저장", async () => {
        const doc = documentFor("t2e-browser-procedure", record(origin, steps));
        await remember(owner, origin, { skill: doc });
        notice.textContent = "이 사이트에서 검토한 단계를 저장했어요.";
      });
      const history = (await stored(owner)).find((v) => v.origin === origin);
      if (history?.receipt) {
        const note = doc.createElement("p");
        const state = history.receipt.state === "dispatched" ? "요청 보냄" : "결과 미확인";
        note.textContent = `이전 게시: ${state} · ${new Date(history.receipt.at).toLocaleString("ko-KR")}`;
        box.append(note);
      }
      if (history?.skill) {
        button("저장한 절차 보기", async () => {
          const p = readDocument(history.skill, origin);
          notice.textContent = p.steps.map((step) => stepLabels[step]).join(" → ");
        });
        button("SKILL.md 다운로드", async () => {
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
