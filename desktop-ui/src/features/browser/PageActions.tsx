import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { errorMessage } from "@/lib/error-text";
import { invoke } from "@tauri-apps/api/core";
import { useState } from "react";
import { attempt } from "../attempt";
import { Procedure } from "./Procedure";
type Review = {
  state?: string;
  title: string;
  heading: string;
  links: { label: string; url: string }[];
  search: boolean;
  buttons?: string[];
  upload?: boolean;
  publish?: { ticket: string; destination: string; count: number } | null;
  needsPageClick?: boolean;
  started: number;
};
const actionNotices = {
  focusPicker: {
    ko: "페이지의 파일 선택창을 직접 클릭한 뒤 다시 검토하세요.",
    en: "Click the focused file picker on the page, then review again.",
  },
  reviewFile: {
    ko: "파일 선택 후 탭을 다시 검토하세요.",
    en: "Select a file, then review the tab again.",
  },
  dispatched: {
    ko: "제출 요청을 보냈습니다. 사이트에서 결과를 확인하세요.",
    en: "Form submitted. Check the result on the site.",
  },
  unconfirmed: {
    ko: "제출 결과를 확인할 수 없습니다. 재시도하기 전에 사이트에서 확인하세요.",
    en: "Submission is unconfirmed. Check the site before retrying.",
  },
};
export function PageActions({
  org,
  tab,
  url,
  ko,
}: { org: string; tab: string; url: string; ko: boolean }) {
  const [review, set] = useState<Review | null>(null);
  const [search, edit] = useState("");
  const [error, fail] = useState("");
  const [receipts, showReceipts] = useState<{ origin: string; state: string; at: number }[] | null>(
    null,
  );
  const [steps, setSteps] = useState<string[]>([]);
  const [note, show] = useState("");
  const [confirm, confirmPost] = useState(false);
  const [busy, block] = useState(false);
  const language = ko ? "ko" : "en";
  async function run(action: Record<string, unknown>) {
    if (busy) return;
    block(true);
    fail("");
    await attempt(
      async () => {
        if (action.kind === "receipts") {
          showReceipts(
            await invoke<{ origin: string; state: string; at: number }[]>("browser_page", {
              org,
              tab,
              url,
              action,
            }),
          );
          return;
        }
        const data = await invoke<Review>("browser_page", { org, tab, url, action });
        setSteps((list) => [...list, String(action.kind)].slice(-24));
        if (action.kind === "chooseFile") {
          const notice = data.needsPageClick ? actionNotices.focusPicker : actionNotices.reviewFile;
          show(notice[language]);
          set(null);
        }
        if (action.kind === "publish") {
          const notice =
            data.state === "dispatched" ? actionNotices.dispatched : actionNotices.unconfirmed;
          show(notice[language]);
          confirmPost(false);
          set(null);
        }
        if (action.kind === "inspect") {
          confirmPost(false);
          set(data);
          edit("");
        }
      },
      async (cause) => {
        set(null);
        fail(
          errorMessage(
            cause,
            ko ? "이 탭에서 동작을 마치지 못했어요." : "Could not finish this action in the tab.",
          ),
        );
      },
      async () => {
        block(false);
      },
    );
  }
  async function navigate(target: string) {
    if (
      !review?.links.some((link) => link.url === target) ||
      new URL(target).origin !== new URL(url).origin
    )
      return;
    block(true);
    await attempt(
      async () => {
        await invoke("browser_control", { request: { kind: "navigate", org, tab, url: target } });
        set(null);
      },
      async (cause) => {
        fail(errorMessage(cause, ko ? "링크로 이동하지 못했어요." : "Could not open the link."));
      },
      async () => {
        block(false);
      },
    );
  }
  return (
    <section className="flex flex-col items-start justify-items-start gap-3">
      <Button variant="outline" disabled={busy} onClick={() => run({ kind: "inspect" })}>
        {ko ? "이 탭 동작 검토" : "Review this tab's actions"}
      </Button>
      {note && <output className="text-[13px] text-muted-foreground">{note}</output>}
      <Button variant="ghost" disabled={busy} onClick={() => run({ kind: "receipts" })}>
        {ko ? "게시 기록 보기" : "View publication receipts"}
      </Button>
      {receipts && (
        <ul className="flex flex-col gap-1.5 text-[13px]">
          {receipts.map((row, i) => (
            <li key={`${row.at}-${i}`}>
              {new Date(row.at * 1000).toLocaleString()} · {row.origin} · {row.state}
            </li>
          ))}
        </ul>
      )}
      <Procedure org={org} url={url} steps={steps} ko={ko} />
      {error && (
        <p role="alert" className="text-[13px] text-destructive">
          {error}
        </p>
      )}
      {review && (
        <>
          <p className="text-[13px] leading-relaxed text-muted-foreground">
            {review.title} {review.heading}
          </p>
          <Button
            disabled={busy}
            onClick={() => run({ kind: "scroll", started: review.started, direction: "up" })}
          >
            {ko ? "위로 스크롤" : "Scroll page up"}
          </Button>
          <Button
            disabled={busy}
            onClick={() => run({ kind: "scroll", started: review.started, direction: "down" })}
          >
            {ko ? "아래로 스크롤" : "Scroll page down"}
          </Button>
          {review.buttons?.map((label) => (
            <Button
              key={label}
              disabled={busy}
              onClick={() => run({ kind: "button", label, started: review.started })}
            >
              {label}
            </Button>
          ))}
          {review.upload && (
            <Button
              disabled={busy}
              onClick={() => run({ kind: "chooseFile", started: review.started })}
            >
              {ko ? "페이지에서 첨부 파일 고르기" : "Choose attachment on page"}
            </Button>
          )}
          {review.publish && (
            <div>
              <p className="text-[13px] leading-relaxed text-muted-foreground">
                {review.publish.destination} · {review.publish.count} {ko ? "개 파일" : "file(s)"}
              </p>
              {confirm ? (
                <Button
                  disabled={busy}
                  onClick={() =>
                    run({
                      kind: "publish",
                      started: review.started,
                      ticket: review.publish?.ticket,
                    })
                  }
                >
                  {ko ? "선택 파일 게시 확인" : "Confirm publishing selected files"}
                </Button>
              ) : (
                <Button disabled={busy} onClick={() => confirmPost(true)}>
                  {ko ? "게시 검토" : "Review publication"}
                </Button>
              )}
              {confirm && (
                <Button variant="ghost" onClick={() => confirmPost(false)}>
                  {ko ? "취소" : "Cancel publication"}
                </Button>
              )}
            </div>
          )}
          {review.search && (
            <label className="flex w-full flex-col gap-1.5 text-[13px] font-medium">
              {ko ? "빈 검색창에 채울 내용" : "Text for empty search field"}
              <Input value={search} maxLength={256} onChange={(e) => edit(e.target.value)} />
              <Button
                disabled={busy || !search}
                onClick={() => run({ kind: "search", started: review.started, text: search })}
              >
                {ko ? "검색창 채우기" : "Fill page search"}
              </Button>
            </label>
          )}
          <ul className="flex flex-col gap-1.5 text-[13px]">
            {review.links.map((link, i) => (
              <li key={`${link.url}-${i}`}>
                <Button variant="ghost" disabled={busy} onClick={() => navigate(link.url)}>
                  {link.label}
                </Button>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
