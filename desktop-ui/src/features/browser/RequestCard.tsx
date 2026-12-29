import { Button } from "@/components/ui/button";
import { ErrorLine } from "@/components/ui/error-line";
import { attempt } from "@/lib/attempt";
import { errorMessage } from "@/lib/error-text";
import { formatDateTime } from "@/lib/format";
import { signals } from "@/lib/signals";
import { textFor } from "@/lib/translation";
import { invoke } from "@tauri-apps/api/core";
import { useState } from "react";
import { PairedChrome } from "./PairedChrome";
import { useMatchingBrowserTab } from "./open-tabs";
import { type BrowserRequest, browserSteps, parseBrowserRequest } from "./request";

type Review = {
  title: string;
  heading: string;
  started: number;
  links: { url: string }[];
  buttons?: string[];
  search: boolean;
};
type Receipt = { origin: string; step: string; state: string; at: number };
type Draft = { projectId: string; sessionId: string };

function runnable(request: BrowserRequest) {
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
function details(request: BrowserRequest, language: "en" | "ko") {
  const t = textFor(language);
  if (request.action === "search" && request.text)
    return `${t("Search", "검색어")} · ${request.text}`;
  if (request.action === "button" && request.label)
    return `${t("Button", "버튼")} · ${request.label}`;
  if (request.action === "scroll" && request.direction)
    return `${t("Direction", "방향")} · ${
      request.direction === "up" ? t("Up", "위") : t("Down", "아래")
    }`;
  if (request.action === "navigate" && request.target)
    return `${t("Link", "이동할 주소")} · ${request.target}`;
  return "";
}

function HiddenTabStep({
  request,
  org,
  language,
  onDraft,
}: {
  request: BrowserRequest;
  org: string;
  language: "en" | "ko";
  onDraft: (text: string) => void;
}) {
  const tab = useMatchingBrowserTab(org, request.url);
  const step = runnable(request);
  const [busy, wait] = useState(false);
  const [result, report] = useState("");
  const [error, fail] = useState("");
  const t = textFor(language);
  if (!step)
    return (
      <p className="text-[13px] text-muted-foreground">
        {t("Use connected Chrome for this step.", "이 단계는 연결된 Chrome에서 진행해 주세요.")}
      </p>
    );
  if (!tab) return null;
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
          (step.kind === "button" && !review.buttons?.includes(step.label)) ||
          (step.kind === "link" && !review.links.some((l) => l.url === step.target))
        )
          throw Error(
            t(
              "This step is unavailable on the current page.",
              "현재 페이지에서 이 동작을 확인할 수 없어요.",
            ),
          );
        if (step.kind !== "inspect")
          await invoke("browser_page", { ...target, action: { ...step, started: review.started } });
        const label = {
          inspect:
            [review.title, review.heading].filter(Boolean).join(" · ") ||
            t("Page reviewed", "페이지 확인됨"),
          search: t("Search field filled", "검색창을 채웠어요"),
          scroll: t("Page scrolled", "스크롤했어요"),
          button: t("Button clicked", "버튼을 눌렀어요"),
          link: t("Link opened", "링크로 이동했어요"),
        }[step.kind];
        report([new URL(request.url).origin, label].join(" · "));
      },
      async (e) =>
        fail(errorMessage(e, t("Could not run this step.", "이 단계를 실행하지 못했어요."))),
      async () => wait(false),
    );
  }
  return (
    <div className="flex flex-col items-start gap-2">
      <Button variant="outline" disabled={busy || !!result} onClick={() => void run()}>
        {t("Run reviewed step in the hidden tab", "검토한 단계를 숨긴 탭에서 실행")}
      </Button>
      <ErrorLine>{error}</ErrorLine>
      {result && (
        <>
          <output className="text-[13px]">{result}</output>
          <Button variant="ghost" onClick={() => onDraft(result)}>
            {t("Use browser result in draft", "브라우저 결과를 초안에 넣기")}
          </Button>
        </>
      )}
    </div>
  );
}

export function BrowserRequestCard({
  source,
  org,
  language,
  projectId,
  sessionId,
}: { source: string; org: string; language: "en" | "ko" } & Draft) {
  const [busy, wait] = useState(false);
  const [error, fail] = useState("");
  const [receipt, show] = useState<Receipt | null | undefined>();
  const request = parseBrowserRequest(source);
  const t = textFor(language);
  if (!request)
    return <output>{t("Unsupported browser request", "지원하지 않는 브라우저 요청")}</output>;
  const draft = (text: string) => signals.uiRequest.send({ projectId, sessionId, text });
  const detail = details(request, language);
  const isChromeOnly = request.action === "chooseFile" || request.action === "publish";
  async function receipts() {
    if (!request) return;
    wait(true);
    fail("");
    await attempt(
      async () => {
        const rows = await invoke<Receipt[]>("chrome_review_receipts", {
          organizationId: org,
          threadId: sessionId,
        });
        const origin = new URL(request.url).origin;
        show(rows.filter((r) => r.origin === origin && r.step === request.action).at(-1) ?? null);
      },
      async (e) => {
        show(undefined);
        fail(
          errorMessage(e, t("Could not read Chrome results.", "Chrome 작업 결과를 읽지 못했어요.")),
        );
      },
      async () => wait(false),
    );
  }
  return (
    <section
      aria-label={t("Proposed browser step", "제안한 브라우저 작업")}
      className="flex flex-col items-stretch gap-3 rounded-xl border border-border/50 bg-card p-4 shadow-[var(--shadow-row)]"
    >
      <p className="text-[13px] font-medium">
        {browserSteps[request.action][language]} · {request.url}
      </p>
      {detail && <p className="text-[13px] text-muted-foreground">{detail}</p>}
      <div className="inline-card-actions">
        {!isChromeOnly && (
          <Button onClick={() => signals.openChatLink.send({ url: request.url, org })}>
            {t("Review proposed browser step", "제안한 브라우저 작업 검토")}
          </Button>
        )}
        <PairedChrome
          org={org}
          thread={sessionId}
          url={request.url}
          language={language}
          label={t("Review in conversation Chrome group", "대화 Chrome 그룹에서 검토")}
        />
        <Button variant="outline" disabled={busy} onClick={() => void receipts()}>
          {t("Check shared Chrome results", "Chrome 작업 결과 확인")}
        </Button>
      </div>
      <HiddenTabStep
        key={source + org}
        request={request}
        org={org}
        language={language}
        onDraft={draft}
      />
      {receipt && (
        <div className="flex flex-col items-start gap-2">
          <p className="text-[13px]">
            {t("Latest result shared in this conversation", "대화에서 공유한 최근 결과")} ·{" "}
            {formatDateTime(receipt.at * 1000)} ·{" "}
            {[receipt.origin, receipt.step, receipt.state].join(" · ")}
          </p>
          <Button
            variant="outline"
            onClick={() => draft([receipt.origin, receipt.step, receipt.state].join(" · "))}
          >
            {t("Use result in draft", "결과를 초안에 넣기")}
          </Button>
        </div>
      )}
      {receipt === null && (
        <p className="text-[13px] text-muted-foreground">
          {t("No matching result has been shared.", "공유된 결과가 없어요.")}
        </p>
      )}
      <ErrorLine>{error}</ErrorLine>
    </section>
  );
}
