import { ChatAddonBlock } from "@/features/addons/ChatAddonBlock";
import { ChromeImport } from "@/features/browser/ChromeImport";
import { BrowserRequestCard } from "@/features/browser/RequestCard";
import { addonDraftId, addonDraftSchema } from "@/lib/addon-draft";
import { attemptSync } from "@/lib/attempt";
import {
  blockLanguage,
  cardReference,
  chartSchema,
  journalReferenceSchema,
  parseBlock,
  routineReferenceSchema,
} from "@/lib/chat-blocks";
import { fileReference, showInCodeView } from "@/lib/code-view";
import { confirmTicketId, confirmTicketSchema } from "@/lib/confirm-ticket";
import { connectorDraftId, connectorDraftSchema } from "@/lib/connector-actions";
import { mediaReference } from "@/lib/creative-media";
import { displayLanguage } from "@/lib/error-text";
import { botOwner } from "@/lib/host-workspace";
import { TAGS } from "@/lib/orgs";
import { storageCardSchema, storageTicket } from "@/lib/storage";
import {
  Children,
  Component,
  type ReactNode,
  Suspense,
  isValidElement,
  lazy,
  useCallback,
  useMemo,
} from "react";
import ReactMarkdown, { defaultUrlTransform } from "react-markdown";
import remarkGfm from "remark-gfm";
import { ChatLink } from "../chat-link";
import { JournalPanel } from "../journal-panel";
import { MediaPreviewButton } from "../media-preview";
import { Pressable } from "../ui/rows";
import { useWorkbench } from "../workbench";
import { ChatAddonDraft } from "./addon-draft";
import { ChatBot } from "./bot";
import { ChatBotTasks } from "./bot-tasks";
import { ChatChart } from "./chart";
import { ChatConfirm } from "./confirm";
import { ChatConnectorDraft } from "./connector-draft";
import { ChatGit, gitCardSchema } from "./git";
import { ChatHandoff } from "./handoff";
import { ChatPlan } from "./plan";
import { ChatPrStack, prStackSchema } from "./pr-stack";
import { ChatReview, reviewSchema } from "./review";
import { ChatRoutine } from "./routine";
import { ChatStorage } from "./storage";
import { ChatTelegram } from "./telegram";
const handoffSchema = z.object({ botId: z.string().min(1).max(100) });
const planSchema = z.object({
  botId: z.string().min(1).max(100),
  planId: z.string().min(1).max(100),
});
import { z } from "zod";
const telegramSchema = z.object({ org: z.enum(TAGS) });
import { ChatSuggestion } from "../suggestions-panel";
import { ChatFlow } from "./flow";
import { ChatNext, nextSchema } from "./next";
import "./styles.css";
const ChatAgentUi = lazy(() => import("./agent-ui").then((m) => ({ default: m.ChatAgentUi })));
const ChatDiagram = lazy(() => import("./diagram"));
class BlockBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? (
      <p className="chat-block-error" role="alert">
        블록을 불러오지 못했어요. 대화를 다시 열어 주세요.
      </p>
    ) : (
      this.props.children
    );
  }
}

function Block({
  language,
  source,
  projectId,
  sessionId,
  messageId,
  canExecute,
}: {
  language: string;
  source: string;
  projectId: string;
  sessionId: string;
  messageId: string;
  canExecute: boolean;
}) {
  return attemptSync(
    () => {
      if (language === "t2e-ui")
        return (
          <Suspense fallback={<output>화면 준비 중…</output>}>
            <ChatAgentUi
              source={source}
              projectId={projectId}
              sessionId={sessionId}
              canExecute={canExecute}
            />
          </Suspense>
        );
      if (language === "t2e-addon") return <ChatAddonBlock source={source} />;
      if (language === "t2e-chrome-import")
        return canExecute ? (
          <ChromeImport org={botOwner(projectId)} ko={displayLanguage() === "ko"} />
        ) : null;
      if (language === "t2e-browser-request")
        return canExecute ? (
          <BrowserRequestCard
            source={source}
            org={botOwner(projectId)}
            ko={displayLanguage() === "ko"}
            projectId={projectId}
            sessionId={sessionId}
          />
        ) : null;
      if (language === "mermaid")
        return (
          <Suspense fallback={<output>도식 준비 중…</output>}>
            <ChatDiagram source={source} />
          </Suspense>
        );
      if (language === "chart" || language === "t2e-chart")
        return <ChatChart chart={parseBlock(chartSchema, source)} />;
      if (language === "t2e-flow")
        return (
          <ChatFlow thread={sessionId} id={cardReference(source) ?? ""} canExecute={canExecute} />
        );
      if (language === "t2e-suggestion")
        return (
          <ChatSuggestion
            id={parseBlock(routineReferenceSchema, source).id}
            canExecute={canExecute}
          />
        );
      if (language === "t2e-plan") {
        const p = parseBlock(planSchema, source);
        return (
          <ChatPlan
            botId={p.botId}
            planId={p.planId}
            sessionId={sessionId}
            messageId={messageId}
            canExecute={canExecute}
          />
        );
      }
      if (language === "t2e-pr-stack")
        return (
          <ChatPrStack
            card={parseBlock(prStackSchema, source)}
            sessionId={sessionId}
            canExecute={canExecute}
          />
        );
      if (language === "t2e-git")
        return (
          <ChatGit
            card={parseBlock(gitCardSchema, source)}
            sessionId={sessionId}
            canExecute={canExecute}
          />
        );
      if (language === "t2e-storage")
        return (
          <ChatStorage
            ticket={parseBlock(storageCardSchema, source).ticket}
            sessionId={sessionId}
            canExecute={canExecute}
          />
        );
      if (language === "t2e-confirm")
        return (
          <ChatConfirm
            ticket={parseBlock(confirmTicketSchema, source).ticket}
            canExecute={canExecute}
          />
        );
      if (language === "t2e-connector-draft")
        return (
          <ChatConnectorDraft
            id={parseBlock(connectorDraftSchema, source).id}
            canExecute={canExecute}
          />
        );
      if (language === "t2e-addon-draft")
        return (
          <ChatAddonDraft id={parseBlock(addonDraftSchema, source).id} canExecute={canExecute} />
        );
      if (language === "t2e-handoff")
        return <ChatHandoff botId={parseBlock(handoffSchema, source).botId} />;
      if (language === "t2e-telegram")
        return (
          <ChatTelegram org={parseBlock(telegramSchema, source).org} canExecute={canExecute} />
        );
      if (language === "t2e-bot-tasks")
        return <ChatBotTasks id={parseBlock(routineReferenceSchema, source).id} />;
      if (language === "t2e-review")
        return (
          <ChatReview
            review={parseBlock(reviewSchema, source)}
            sessionId={sessionId}
            messageId={messageId}
            canExecute={canExecute}
          />
        );
      if (language === "t2e-next")
        return (
          <ChatNext
            options={parseBlock(nextSchema, source).options}
            sessionId={sessionId}
            messageId={messageId}
            canExecute={canExecute}
          />
        );
      if (language === "t2e-bot")
        return (
          <ChatBot id={cardReference(source) ?? ""} projectId={projectId} canExecute={canExecute} />
        );
      if (language === "t2e-journal") {
        const board = parseBlock(journalReferenceSchema, source);
        return (
          <JournalPanel
            org={board.tag || "all"}
            embedded
            presentation="brief"
            initialPeriod={board.period}
            initialDate={board.date}
            initialTag={board.tag || "all"}
            readOnly={!canExecute}
            projectId={projectId}
          />
        );
      }
      return (
        <ChatRoutine
          id={parseBlock(routineReferenceSchema, source).id}
          projectId={projectId}
          canExecute={canExecute}
        />
      );
    },
    () => {
      return (
        <div className="chat-block">
          <output>블록 작성 중이거나 형식을 확인해야 해요.</output>
          <details>
            <summary>원문 보기</summary>
            <pre>{source}</pre>
          </details>
        </div>
      );
    },
  );
}
export function ChatMarkdown({
  text,
  projectId,
  sessionId = "",
  messageId = "",
  canExecute,
  assistant,
}: {
  text: string;
  projectId: string;
  sessionId?: string;
  messageId?: string;
  canExecute: boolean;
  assistant: boolean;
}) {
  const { open } = useWorkbench();
  const openFile = useCallback(
    (ref: { path: string; line?: number }) => {
      showInCodeView({ sessionId, ...ref, tab: "files" });
      open("changes");
    },
    [sessionId, open],
  );
  const components = useMemo(
    () => ({
      a: ({ href, children }: { href?: string; children?: ReactNode }) => {
        if (
          Children.toArray(children).some(
            (child) =>
              isValidElement<{ node?: { tagName?: string } }>(child) &&
              child.props.node?.tagName === "img",
          )
        )
          return <>{children}</>;
        const item = href
          ? mediaReference(href, projectId, typeof children === "string" ? children : "결과물")
          : null;
        return item ? (
          <MediaPreviewButton item={item}>{children}</MediaPreviewButton>
        ) : (
          <ChatLink href={href} projectId={projectId} sessionId={sessionId}>
            {children}
          </ChatLink>
        );
      },
      img: ({ src, alt }: { src?: string; alt?: string }) => {
        const item = src ? mediaReference(src, projectId, alt || "이미지", "image") : null;
        return item ? (
          <MediaPreviewButton item={item}>
            {item.path ? (
              <span>{alt || "이미지"} · 미리보기</span>
            ) : (
              <img src={src} alt={alt || "이미지"} loading="lazy" />
            )}
          </MediaPreviewButton>
        ) : (
          <span>{alt || "이미지 주소를 확인해 주세요."}</span>
        );
      },
      code: ({ children, className }: { children?: ReactNode; className?: string }) => {
        const ref =
          !className && sessionId && typeof children === "string" ? fileReference(children) : null;
        return ref ? (
          <Pressable
            type="button"
            className="file-ref"
            title="코드에서 보기"
            onClick={() => openFile(ref)}
          >
            <code>{children}</code>
          </Pressable>
        ) : (
          <code className={className}>{children}</code>
        );
      },
      pre: ({ children }: { children?: ReactNode }) => {
        const code = Children.toArray(children)[0];
        if (assistant && isValidElement<{ className?: string; children?: ReactNode }>(code)) {
          const language = blockLanguage(code.props.className?.replace(/^language-/, "") || "");
          const source = String(code.props.children || "").trimEnd();
          const card = language === "t2e-bot" || language === "t2e-flow";
          if (
            !(card && cardReference(source) === null) &&
            !(language === "t2e-storage" && storageTicket(source) === null) &&
            !(language === "t2e-confirm" && confirmTicketId(source) === null) &&
            !(language === "t2e-connector-draft" && connectorDraftId(source) === null) &&
            !(language === "t2e-addon-draft" && addonDraftId(source) === null) &&
            [
              "mermaid",
              "chart",
              "t2e-chart",
              "t2e-routine",
              "t2e-journal",
              "t2e-bot",
              "t2e-ui",
              "t2e-bot-tasks",
              "t2e-flow",
              "t2e-next",
              "t2e-suggestion",
              "t2e-review",
              "t2e-telegram",
              "t2e-plan",
              "t2e-handoff",
              "t2e-git",
              "t2e-pr-stack",
              "t2e-addon",
              "t2e-chrome-import",
              "t2e-browser-request",
              "t2e-storage",
              "t2e-confirm",
              "t2e-connector-draft",
              "t2e-addon-draft",
            ].includes(language)
          )
            return (
              <BlockBoundary>
                <Block
                  language={language}
                  source={source}
                  projectId={projectId}
                  sessionId={sessionId}
                  messageId={messageId}
                  canExecute={canExecute}
                />
              </BlockBoundary>
            );
        }
        return <pre>{children}</pre>;
      },
    }),
    [assistant, projectId, sessionId, messageId, canExecute, openFile],
  );
  return (
    <ReactMarkdown
      urlTransform={(url) =>
        url.startsWith("/") && !url.startsWith("//") ? url : defaultUrlTransform(url)
      }
      remarkPlugins={[remarkGfm]}
      components={components}
    >
      {text}
    </ReactMarkdown>
  );
}
