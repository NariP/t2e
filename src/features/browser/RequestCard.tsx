import { invoke } from "@tauri-apps/api/core";
import { useState } from "react";
import { Button } from "../../components/ui/button";
import { attempt, attemptSync } from "../../lib/attempt";
import { BackgroundStep } from "./BackgroundStep";
import { PairedChrome } from "./PairedChrome";
import { openBrowserLink } from "./Panel";
import { browserSteps, parseBrowserRequest } from "./request";

type Receipt = { origin: string; step: string; state: string; at: number };
export function BrowserRequestCard({
  source,
  organization,
  ko,
  thread,
  onDraft,
}: {
  onDraft?: (text: string) => void;
  thread?: string;
  source: string;
  organization: string | null;
  ko: boolean;
}) {
  const [error, fail] = useState("");
  const [result, show] = useState<Receipt | null | undefined>();
  const [busy, wait] = useState(false);
  const request = parseBrowserRequest(source);
  if (!request)
    return <output>{ko ? "지원하지 않는 브라우저 요청" : "Unsupported browser request"}</output>;
  return (
    <section>
      <p>
        {browserSteps[request.action][ko ? 1 : 0]} · {request.url}
      </p>
      <Button
        disabled={!organization}
        onClick={() =>
          attemptSync(
            () => {
              if (organization) openBrowserLink(organization, request.url, request.action);
            },
            (cause) => fail(String(cause)),
          )
        }
      >
        {ko ? "제안한 브라우저 작업 검토" : "Review proposed browser step"}
      </Button>
      {organization && (
        <BackgroundStep
          key={source + organization}
          request={request}
          org={organization}
          ko={ko}
          onDraft={onDraft}
        />
      )}
      {organization && thread && (
        <PairedChrome
          org={organization}
          thread={thread}
          url={request.url}
          ko={ko}
          label={ko ? "대화 Chrome 그룹에서 검토" : "Review in conversation Chrome group"}
        />
      )}
      {organization && thread && (
        <>
          <Button
            variant="ghost"
            disabled={busy}
            onClick={async () => {
              wait(true);
              fail("");
              await attempt(
                async () => {
                  const entries = await invoke<Receipt[]>("chrome_review_receipts", {
                    organizationId: organization,
                    threadId: thread,
                  });
                  show(
                    entries.find(
                      (r) => r.origin === new URL(request.url).origin && r.step === request.action,
                    ) ?? null,
                  );
                },
                async (e) => {
                  show(undefined);
                  fail(String(e));
                },
                async () => wait(false),
              );
            }}
          >
            {ko ? "Chrome 작업 결과 확인" : "Check shared Chrome results"}
          </Button>
          {result && (
            <div>
              <p>
                {ko ? "대화에서 공유한 최근 결과" : "Latest result shared in this conversation"} ·{" "}
                {new Date(result.at * 1000).toLocaleString()} · {result.origin} · {result.step} ·{" "}
                {result.state}
              </p>
              <Button
                variant="outline"
                disabled={!onDraft}
                onClick={() => onDraft?.([result.origin, result.step, result.state].join(" · "))}
              >
                {ko ? "결과를 초안에 넣기" : "Use result in draft"}
              </Button>
            </div>
          )}
          {result === null && (
            <p>{ko ? "공유된 결과가 없어요." : "No matching result has been shared."}</p>
          )}
        </>
      )}
      {!organization && (
        <p>
          {ko
            ? "이 작업을 검토할 조직을 선택하세요."
            : "Choose an organization to review this step."}
        </p>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
