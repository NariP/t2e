import { useText } from "@/features/organizations/language";
import { errorText } from "@/lib/error-text";
import { type BoardMessage, type BoardRef, p2, requireP2 } from "@/lib/p2-commands";
import { useAction } from "@/lib/use-action";
import { CheckCheck, MessagesSquare, RefreshCw } from "lucide-react";
import { useId, useState } from "react";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import { ErrorLine } from "./ui/error-line";
import { Textarea } from "./ui/input";
import { StatusBadge } from "./ui/status-badge";

export type Peer = { id: string; title: string };

export const paths = (value: string) =>
  value
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
export const accessDenied = "Swarm board access denied outside its organization or repository.";

export function useOperation() {
  const t = useText();
  const { busy, error, run } = useAction<unknown>(null);
  return {
    busy,
    error,
    run: (work: () => Promise<void>) =>
      run(work, (reason) => {
        const { text, detail } = errorText(reason);
        if ((detail ?? text) === accessDenied)
          return {
            text: t(
              "You can only open boards that belong to the current organization and repository.",
              "현재 조직과 저장소에 속한 보드만 열 수 있어요.",
            ),
          };
        return reason;
      }),
  };
}

export function ArtifactPaths({ items }: { items: string[] }) {
  return items.length ? (
    <ul className="swarm-paths">
      {[...new Set(items)].map((path) => (
        <li key={path}>
          <code>{path}</code>
        </li>
      ))}
    </ul>
  ) : null;
}

export function Mentions({
  board,
  initial,
  peers,
}: { board: BoardRef; initial: BoardMessage[]; peers: Peer[] }) {
  const t = useText();
  const [unread, setUnread] = useState(initial);
  const [checked, setChecked] = useState<string[]>([]);
  const [body, setBody] = useState("");
  const [files, setFiles] = useState("");
  const [sent, setSent] = useState<BoardMessage | null>(null);
  const { run, busy, error } = useOperation();
  const id = useId();
  const handles = Array.from(body.matchAll(/(?:^|\s)@[\w-]+/gu), (match) =>
    match[0].trim().slice(1).toLowerCase(),
  );
  const mentions = [...new Set(handles)];
  async function refresh() {
    const messages = requireP2(await p2.swarmBoardUnreadMentions(board));
    setUnread(messages);
    setChecked([]);
  }
  function acknowledge() {
    run(async () => {
      requireP2(
        await p2.swarmBoardAckMentions({
          ...board,
          mentionHandle: board.thread,
          messageIds: checked,
        }),
      );
      setUnread(unread.filter((message) => !checked.includes(message.id)));
      setChecked([]);
    });
  }
  return (
    <section className="swarm-card" aria-label={t("Mentions", "멘션")}>
      <div className="swarm-row">
        <h3>
          <MessagesSquare />
          {t("Unread mentions", "미확인 멘션")}{" "}
          <StatusBadge tone="info">{unread.length}</StatusBadge>
        </h3>
        <Button
          type="button"
          size="xs"
          variant="ghost"
          disabled={busy}
          onClick={() => run(refresh)}
        >
          <RefreshCw />
          {t("Refresh", "새로고침")}
        </Button>
      </div>
      <ErrorLine
        error={error}
        failed={{ en: "Could not handle the mentions.", ko: "멘션을 처리하지 못했어요." }}
      />
      <fieldset disabled={busy}>
        {unread.length ? (
          <>
            <ul className="swarm-list">
              {unread.map((message) => (
                <li key={message.id} className="swarm-message">
                  <Checkbox
                    checked={checked.includes(message.id)}
                    onChange={(value) =>
                      setChecked(
                        value ? [...checked, message.id] : checked.filter((v) => v !== message.id),
                      )
                    }
                  >
                    <strong>@{message.author}</strong>
                    <span className="swarm-body">{message.body}</span>
                  </Checkbox>
                  <ArtifactPaths items={message.artifactPaths} />
                </li>
              ))}
            </ul>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={acknowledge}
              disabled={!checked.length}
            >
              <CheckCheck />
              {t("Mark chosen mentions read", "선택한 멘션 확인")}
            </Button>
          </>
        ) : (
          <p>{t("No mentions to check.", "확인할 멘션이 없어요.")}</p>
        )}
        <form
          onSubmit={(event) => {
            event.preventDefault();
            run(async () => {
              const message = requireP2(
                await p2.swarmBoardPostMessage({
                  ...board,
                  messageId: crypto.randomUUID(),
                  body: body.trim(),
                  mentions,
                  artifactPaths: paths(files),
                }),
              );
              setSent(message);
              setBody("");
              setFiles("");
              if (message.mentions.includes(board.thread.toLowerCase())) await refresh();
            });
          }}
        >
          <label htmlFor={id}>{t("Handoff note", "인계 내용")}</label>
          {peers.length > 0 && (
            <details className="swarm-peers">
              <summary>{t("Choose chats to mention", "멘션할 대화 선택")}</summary>
              {peers.map((peer) => (
                <Button
                  key={peer.id}
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={
                    mentions.includes(peer.id.toLowerCase()) ||
                    body.trimEnd().length + peer.id.length + 3 > 4000
                  }
                  onClick={(event) => {
                    setBody(`${[body.trimEnd(), `@${peer.id}`].filter(Boolean).join(" ")} `);
                    event.currentTarget.closest("details")?.removeAttribute("open");
                    document.getElementById(id)?.focus();
                  }}
                >
                  <span>{peer.title}</span>
                  <code>@{peer.id}</code>
                </Button>
              ))}
            </details>
          )}
          <Textarea
            id={id}
            size="sm"
            required
            value={body}
            maxLength={4000}
            placeholder={t(
              "@chatID Please check the next task.",
              "@대화ID 다음 작업을 확인해 주세요.",
            )}
            onChange={(e) => setBody(e.target.value)}
          />
          <label htmlFor={`${id}-files`}>{t("Handoff output paths", "인계 결과물 경로")}</label>
          <Textarea
            size="sm"
            id={`${id}-files`}
            value={files}
            onChange={(e) => setFiles(e.target.value)}
            placeholder={t("Optional · One path per line", "선택 사항 · 한 줄에 한 경로")}
          />
          <Button type="submit" size="sm" disabled={!mentions.length}>
            {t("Send message", "메시지 보내기")}
          </Button>
        </form>
        {sent && (
          <div className="swarm-message" aria-live="polite">
            <small>{t("Sent message", "보낸 메시지")}</small>
            <p>{sent.body}</p>
            <ArtifactPaths items={sent.artifactPaths} />
          </div>
        )}
      </fieldset>
    </section>
  );
}
