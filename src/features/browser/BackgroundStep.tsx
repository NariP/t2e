import { invoke } from "@tauri-apps/api/core";
import { useState } from "react";
import { Button } from "../../components/ui/button";
import { attempt } from "../../lib/attempt";
import { matchingBrowserTab } from "./Panel";
import type { BrowserRequest } from "./request";
type Review = {
  title: string;
  heading: string;
  started: number;
  links: { url: string }[];
  buttons: string[];
  search: boolean;
};
function action(request: BrowserRequest) {
  switch (request.action) {
    case "inspect":
      return { kind: "inspect" } as const;
    case "search":
      return request.text ? ({ kind: "search", text: request.text } as const) : null;
    case "button":
      return request.label ? ({ kind: "button", label: request.label } as const) : null;
    case "scroll":
      return request.direction ? ({ kind: "scroll", direction: request.direction } as const) : null;
    case "navigate":
      return request.target && URL.parse(request.target)?.origin === URL.parse(request.url)?.origin
        ? ({ kind: "link", target: request.target } as const)
        : null;
    default:
      return null;
  }
}
export function BackgroundStep({
  request,
  org,
  ko,
  onDraft,
}: { request: BrowserRequest; org: string; ko: boolean; onDraft?: (text: string) => void }) {
  const step = action(request);
  const tab = matchingBrowserTab(org, request.url);
  const [busy, wait] = useState(false);
  const [result, report] = useState("");
  const [error, fail] = useState("");
  if (!step || !tab) return null;
  const detail = Object.values(step).slice(1).join(" ");
  async function run() {
    if (!step || !tab || busy || result) return;
    wait(true);
    fail("");
    await attempt(
      async () => {
        const target = { org, tab, url: request.url };
        const review = await invoke<Review>("browser_page", {
          ...target,
          action: { kind: "inspect" },
        });
        if (
          (step.kind === "search" && !review.search) ||
          (step.kind === "button" && !review.buttons.includes(step.label)) ||
          (step.kind === "link" && !review.links.some((l) => l.url === step.target))
        ) {
          throw Error(
            ko
              ? "현재 페이지에서 이 동작을 확인할 수 없어요."
              : "This step is unavailable on the current page.",
          );
        }
        if (step.kind !== "inspect")
          await invoke("browser_page", { ...target, action: { ...step, started: review.started } });
        const label = {
          inspect:
            [review.title, review.heading].filter(Boolean).join(" · ") ||
            (ko ? "페이지 확인됨" : "Page reviewed"),
          search: ko ? "검색창을 채웠어요" : "Search field filled",
          scroll: ko ? "스크롤했어요" : "Page scrolled",
          button: ko ? "버튼을 눌렀어요" : "Button clicked",
          link: ko ? "링크로 이동했어요" : "Link opened",
        }[step.kind];
        report([new URL(request.url).origin, label].join(" · "));
      },
      async (e) => fail(String(e)),
      async () => wait(false),
    );
  }
  return (
    <div>
      {detail && <p>{detail}</p>}
      <Button variant="outline" disabled={busy || !!result} onClick={() => void run()}>
        {ko ? "검토한 단계를 백그라운드 탭에서 실행" : "Run reviewed step in background tab"}
      </Button>
      {error && <p role="alert">{error}</p>}
      {result && (
        <>
          <output>{result}</output>
          <Button variant="ghost" disabled={!onDraft} onClick={() => onDraft?.(result)}>
            {ko ? "브라우저 결과를 초안에 넣기" : "Use browser result in draft"}
          </Button>
        </>
      )}
    </div>
  );
}
