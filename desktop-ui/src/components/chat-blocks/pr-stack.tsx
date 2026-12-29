import { ErrorLine } from "@/components/ui/error-line";
import { type Text, useText } from "@/features/organizations/language";
import { attempt } from "@/lib/attempt";
import { showInCodeView } from "@/lib/code-view";
import { displayLanguage, errorMessage } from "@/lib/error-text";
import { gitOp } from "@/lib/session-git";
import { call } from "@/lib/workspace";
import { useState } from "react";
import { z } from "zod";
import { GitCards } from "../../features/organizations/GitCards";
import { ChatLink } from "../chat-link";
import { Button } from "../ui/button";
import { MenuButton } from "../ui/rows";
import { StatusBadge } from "../ui/status-badge";
import { useWorkbench } from "../workbench";
import "./pr-stack.css";

const text = (n: number) => z.string().max(n).nullish();
const prSchema = z.looseObject({
  number: z.number(),
  title: text(300),
  head: z.string().max(300),
  base: z.string().max(300),
  state: text(20),
  draft: z.boolean().nullish(),
  review: text(40),
  ci: z.enum(["pass", "pending", "fail"]).nullish(),
  add: z.number().nullish(),
  del: z.number().nullish(),
  url: text(500),
  restackOnto: text(300),
});
export const prStackSchema = z.looseObject({
  repo: text(300),
  branch: z.string().max(300),
  root: z.string().max(300),
  prs: z.array(prSchema).max(40),
  step: z
    .looseObject({ result: z.string().max(20), number: z.number().nullish(), onto: text(300) })
    .nullish(),
  conflicts: z.array(z.string().max(1000)).max(500).nullish(),
});
type Card = z.infer<typeof prStackSchema>;
type Pr = z.infer<typeof prSchema>;
type Tone = "success" | "warning" | "error" | "neutral" | "info" | "review";

function stateBadge(p: Pr): [Tone, string] {
  if (p.state === "MERGED") return ["success", "merged"];
  if (p.state === "CLOSED") return ["neutral", "closed"];
  if (p.draft) return ["neutral", "draft"];
  if (p.review === "APPROVED") return ["success", "approved"];
  if (p.review === "CHANGES_REQUESTED") return ["warning", "changes requested"];
  return ["review", "review"];
}
const ciBadge = (t: Text): Record<string, [Tone, string]> => ({
  pass: ["success", t("CI passed", "CI 통과")],
  pending: ["info", t("CI running", "CI 도는 중")],
  fail: ["error", t("CI failed", "CI 실패")],
});

function Emphasized({ sentence }: { sentence: string }) {
  const [before, bold, after] = sentence.split("*");
  return (
    <>
      {before}
      <b>{bold}</b>
      {after}
    </>
  );
}

function RestackPlan({ t, number, onto }: { t: Text; number: number; onto: string }) {
  return (
    <span>
      <Emphasized
        sentence={t(
          "Will *rebase* #{number} onto {onto} and change the PR base to {onto}. Push uses --force-with-lease.",
          "#{number}를 {onto} 위로 *rebase*하고 PR base를 {onto}로 바꿔요. push는 --force-with-lease.",
          { number, onto },
        )}
      />
    </span>
  );
}

function TopPrHint({ t, number }: { t: Text; number: number }) {
  return (
    <Emphasized
      sentence={t(
        "A lower PR doesn't show what the PRs above it change. To see everything, look at the top one, *#{number}*.",
        "아래 PR만 보면 위 PR 내용이 안 보여요. 다 보려면 맨 위 *#{number}*를 보세요.",
        { number },
      )}
    />
  );
}

export function ChatPrStack({
  card,
  sessionId,
  canExecute,
}: { card: Card; sessionId: string; canExecute: boolean }) {
  const t = useText();
  const { open } = useWorkbench();
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [used, setUsed] = useState("");
  const conflicts = card.conflicts || [];
  const stuck = conflicts.length > 0 || card.step?.result === "conflict";
  const mine = card.prs.find((p) => p.head === card.branch && p.state === "OPEN");
  const moving = card.prs.find((p) => p.restackOnto);
  const openPrs = card.prs.filter((p) => p.state === "OPEN");
  const top = openPrs[openPrs.length - 1];
  const live = canExecute && !!sessionId && !used;
  async function run(name: string, work: () => Promise<unknown>) {
    if (busy || !live) return;
    setBusy(name);
    setError("");
    await attempt(
      async () => {
        await work();
        setUsed(name);
      },
      (e) => {
        setError(
          errorMessage(
            e,
            t("Couldn't finish the PR stack operation.", "PR 스택 작업을 마치지 못했어요."),
          ),
        );
      },
      () => {
        setBusy("");
      },
    );
  }
  const view = (path?: string) => {
    showInCodeView({ sessionId, path, tab: path ? "changes" : undefined });
    open("changes");
  };
  const fix = () =>
    run("fix", () =>
      call("submit_followup", {
        sessionId,
        clientMessageId: crypto.randomUUID(),
        attachments: [],
        immediate: false,
        prompt: t(
          "Restack stopped at a conflict. Resolve the conflicts in the files below, run git add, continue with the Git tool, then run restack again. Preserve both sides’ intent and flag any decisions I need to make.\n{files}",
          "restack이 conflict로 멈췄어요. 아래 파일의 conflict를 resolve하고 git add 한 뒤 git 도구로 continue, 그다음 restack을 다시 해 주세요. 양쪽 의도를 모두 살리고, 판단이 필요한 곳은 알려 주세요.\n{files}",
          { files: conflicts.map((f) => `- ${f}`).join("\n") },
        ),
      }),
    );
  function stackHeader(): [Tone, string] {
    if (stuck) return ["error", "conflict"];
    if (card.step?.result === "done") return ["success", t("Restack done", "restack 완료")];
    if (moving) return ["warning", t("Rebase needed", "rebase 필요")];
    return ["neutral", t("{count}", "{count}개", { count: card.prs.length })];
  }
  const [headTone, headLabel] = stackHeader();

  function renderStackFooter() {
    if (stuck)
      return (
        <>
          <span>
            {conflicts.length === 1
              ? t(
                  "The rebase stopped on 1 conflict. Let the bot fix it and continue, or abort to undo.",
                  "rebase가 conflict 1개로 멈췄어요. 봇이 고쳐서 continue 하거나, abort로 되돌려요.",
                )
              : t(
                  "The rebase stopped on {count} conflicts. Let the bot fix them and continue, or abort to undo.",
                  "rebase가 conflict {count}개로 멈췄어요. 봇이 고쳐서 continue 하거나, abort로 되돌려요.",
                  { count: conflicts.length },
                )}
          </span>
          <span className="pr-stack-space" />
          {live && (
            <>
              <Button
                size="sm"
                variant="ghost"
                disabled={!!busy}
                onClick={() => void run("abort", () => gitOp(sessionId, "abort"))}
              >
                {"abort" as const}
              </Button>
              <Button size="sm" disabled={!!busy} onClick={() => void fix()}>
                {t("Bot fixes and continues", "봇이 고치고 continue")}
              </Button>
            </>
          )}
        </>
      );
    if (card.step?.result === "done")
      return (
        <span>
          {t(
            "Moved #{number} onto {onto} and changed the PR base to {onto}. Pushed with --force-with-lease.",
            "#{number}를 {onto} 위로 옮기고 PR base를 {onto}로 바꿨어요. push는 --force-with-lease로 했어요.",
            { number: card.step.number ?? "", onto: card.step.onto ?? "" },
          )}
        </span>
      );
    if (moving)
      return (
        <>
          <RestackPlan t={t} number={moving.number} onto={moving.restackOnto ?? ""} />
          <span className="pr-stack-space" />
          {live && mine?.number === moving.number ? (
            <GitCards thread={sessionId} language={displayLanguage()} />
          ) : (
            <small>
              {t(
                "You can do this in the chat of branch #{number}.",
                "#{number} 브랜치의 대화에서 할 수 있어요.",
                {
                  number: moving.number,
                },
              )}
            </small>
          )}
        </>
      );
    return (
      <>
        <span>
          {openPrs.length > 1 && top ? (
            <TopPrHint t={t} number={top.number} />
          ) : (
            t("These are stacked PRs.", "쌓인 PR이에요.")
          )}
        </span>
        <span className="pr-stack-space" />
        {mine && sessionId && (
          <Button size="sm" variant="outline" onClick={() => view()}>
            {t("View in code", "코드에서 보기")}
          </Button>
        )}
      </>
    );
  }
  return (
    <div className="chat-block pr-stack" data-tone={headTone}>
      <div className="pr-stack-head">
        <strong>{"PR stack" as const}</strong>
        {card.repo && <code>{card.repo}</code>}
        <span className="pr-stack-space" />
        <StatusBadge tone={headTone}>{headLabel}</StatusBadge>
      </div>
      <ol className="pr-stack-list">
        <li className="pr-stack-row is-base">
          <span className="pr-stack-rail" aria-hidden>
            <i />
          </span>
          <span className="pr-stack-text">
            <b>{card.root}</b>
            <small>{"base" as const}</small>
          </span>
        </li>
        {card.prs.map((p) => {
          const [tone, label] = stateBadge(p);
          const c = p.ci && p.state === "OPEN" ? ciBadge(t)[p.ci] : undefined;
          return (
            <li key={p.number} className="pr-stack-row">
              <span className="pr-stack-rail" aria-hidden>
                <i />
              </span>
              <span className="pr-stack-text">
                <span className="pr-stack-title">
                  <b>
                    #{p.number} {p.title}
                  </b>
                  <StatusBadge tone={tone}>{label}</StatusBadge>
                  {p.restackOnto && (
                    <StatusBadge tone="warning">{t("Base changed", "base 바뀜")}</StatusBadge>
                  )}
                  {c && <StatusBadge tone={c[0]}>{c[1]}</StatusBadge>}
                  {p.head === card.branch && (
                    <span className="pr-stack-chip">{t("This chat", "이 대화")}</span>
                  )}
                </span>
                <small>
                  {p.head} →{" "}
                  {p.restackOnto ? (
                    <>
                      <s>{p.base}</s>{" "}
                      {t("needs to move to {onto}", "{onto} 으로 옮겨야 함", {
                        onto: p.restackOnto,
                      })}
                    </>
                  ) : (
                    p.base
                  )}
                  {p.add != null && p.state === "OPEN" ? ` · +${p.add} −${p.del ?? 0}` : ""}
                </small>
              </span>
              {p.url && (
                <span className="pr-stack-actions">
                  <ChatLink href={p.url} sessionId={sessionId}>
                    {t("Open PR", "PR 열기")}
                  </ChatLink>
                </span>
              )}
            </li>
          );
        })}
      </ol>
      {stuck && conflicts.length > 0 && (
        <ul className="git-card-files pr-stack-files">
          {conflicts.map((f) => (
            <li key={f}>
              <MenuButton
                type="button"
                onClick={() => view(f)}
                title={t("View in code", "코드에서 보기")}
              >
                <code>{f}</code>
              </MenuButton>
            </li>
          ))}
        </ul>
      )}
      <div className="pr-stack-foot">{renderStackFooter()}</div>
      {used && (
        <output data-inline="small">
          {used === "fix"
            ? t("Handed to the bot.", "봇에게 맡겼어요.")
            : t(
                "Ran {name}. The result is in the card below.",
                "{name} 했어요. 결과는 아래 카드에 있어요.",
                {
                  name: used,
                },
              )}
        </output>
      )}
      <ErrorLine>{error}</ErrorLine>
    </div>
  );
}
