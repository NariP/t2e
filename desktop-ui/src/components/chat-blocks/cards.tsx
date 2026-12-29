import { ChatAddonBlock } from "@/features/addons/ChatAddonBlock";
import { ChromeImport } from "@/features/browser/ChromeImport";
import { BrowserRequestCard } from "@/features/browser/RequestCard";
import { useText } from "@/features/organizations/language";
import { addonDraftId } from "@/lib/addon-draft";
import {
  cardReference,
  chartSchema,
  journalReferenceSchema,
  parseBlock,
  routineReferenceSchema,
} from "@/lib/chat-blocks";
import { confirmTicketId } from "@/lib/confirm-ticket";
import { connectorDraftId } from "@/lib/connector-actions";
import { displayLanguage } from "@/lib/error-text";
import { botOwner } from "@/lib/host-workspace";
import { TAGS } from "@/lib/orgs";
import { storageTicket } from "@/lib/storage";
import { type ReactNode, Suspense, lazy } from "react";
import { z } from "zod";
import { JournalPanel } from "../journal-panel";
import { ChatSuggestion } from "../suggestions-panel";
import { ChatAddonDraft } from "./addon-draft";
import { ChatBot } from "./bot";
import { ChatBotTasks } from "./bot-tasks";
import { ChatChart } from "./chart";
import { ChatConfirm } from "./confirm";
import { ChatConnectorDraft } from "./connector-draft";
import { ChatFlow } from "./flow";
import { ChatGit, gitCardSchema } from "./git";
import { ChatHandoff } from "./handoff";
import { ChatNext, nextSchema } from "./next";
import { ChatPermission, permissionSchema } from "./permission";
import { ChatPlan } from "./plan";
import { ChatPrStack, prStackSchema } from "./pr-stack";
import { RepeatSuggestion } from "./repeat-suggestion";
import { ChatReview, reviewSchema } from "./review";
import { ChatRoutine } from "./routine";
import { ChatStorage } from "./storage";
import { ChatTelegram } from "./telegram";
import { SavedWorkflow, WorkflowCard } from "./workflow";

const ChatAgentUi = lazy(() => import("./agent-ui").then((m) => ({ default: m.ChatAgentUi })));
const ChatDiagram = lazy(() => import("./diagram"));
const handoffSchema = z.object({ botId: z.string().min(1).max(100) });
const planSchema = z.object({
  botId: z.string().min(1).max(100),
  planId: z.string().min(1).max(100),
});
const telegramSchema = z.object({ org: z.enum(TAGS) });

export type BlockContext = {
  projectId: string;
  sessionId: string;
  messageId: string;
  canExecute: boolean;
};
export type DrawCard = (context: BlockContext) => ReactNode;
export type ChatCard = { language: string; read: (source: string) => DrawCard | null };

function card<P>(
  language: string,
  parse: (source: string) => P | null,
  render: (props: P, context: BlockContext) => ReactNode,
): ChatCard {
  return {
    language,
    read: (source) => {
      const props = parse(source);
      return props === null ? null : (context) => render(props, context);
    },
  };
}

const asText = (source: string) => source;
const routineId = (source: string) => parseBlock(routineReferenceSchema, source).id;

const workflowBlock = z.union([
  z.object({ id: z.string().uuid() }).strict(),
  z.object({ flow: z.string().uuid(), org: z.string().min(1).max(200) }).strict(),
]);

function Preparing({ what }: { what: "diagram" | "screen" }) {
  const t = useText();
  return (
    <output>
      {what === "diagram"
        ? t("Preparing the diagram…", "도식 준비 중…")
        : t("Preparing the screen…", "화면 준비 중…")}
    </output>
  );
}

export const CHAT_CARDS: readonly ChatCard[] = [
  card("mermaid", asText, (source) => (
    <Suspense fallback={<Preparing what="diagram" />}>
      <ChatDiagram source={source} />
    </Suspense>
  )),
  ...["chart", "t2e-chart"].map((language) =>
    card(
      language,
      (source) => parseBlock(chartSchema, source),
      (chart) => <ChatChart chart={chart} />,
    ),
  ),
  card("t2e-routine", routineId, (id, { projectId, canExecute }) => (
    <ChatRoutine id={id} projectId={projectId} canExecute={canExecute} />
  )),
  card(
    "t2e-journal",
    (source) => parseBlock(journalReferenceSchema, source),
    (board, { projectId, canExecute }) => (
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
    ),
  ),
  card("t2e-bot", cardReference, (id, { projectId, canExecute }) => (
    <ChatBot id={id} projectId={projectId} canExecute={canExecute} />
  )),
  card("t2e-ui", asText, (source, { projectId, sessionId, canExecute }) => (
    <Suspense fallback={<Preparing what="screen" />}>
      <ChatAgentUi
        source={source}
        projectId={projectId}
        sessionId={sessionId}
        canExecute={canExecute}
      />
    </Suspense>
  )),
  card("t2e-bot-tasks", routineId, (id, { sessionId }) => (
    <ChatBotTasks id={id} sessionId={sessionId} />
  )),
  card("t2e-flow", cardReference, (id, { sessionId, canExecute }) => (
    <ChatFlow thread={sessionId} id={id} canExecute={canExecute} />
  )),
  card(
    "t2e-next",
    (source) => parseBlock(nextSchema, source),
    ({ options, exclusive }, { sessionId, messageId, canExecute }) => (
      <ChatNext
        exclusive={exclusive}
        options={options}
        sessionId={sessionId}
        messageId={messageId}
        canExecute={canExecute}
      />
    ),
  ),
  card("t2e-suggestion", routineId, (id, context) => {
    if (/^repeat-\d+$/.test(id)) return <RepeatSuggestion id={Number(id.slice(7))} {...context} />;
    return <ChatSuggestion id={id} canExecute={context.canExecute} />;
  }),
  card(
    "t2e-review",
    (source) => parseBlock(reviewSchema, source),
    (review, { sessionId, messageId, canExecute }) => (
      <ChatReview
        review={review}
        sessionId={sessionId}
        messageId={messageId}
        canExecute={canExecute}
      />
    ),
  ),
  card(
    "t2e-telegram",
    (source) => parseBlock(telegramSchema, source).org,
    (org, { canExecute }) => <ChatTelegram org={org} canExecute={canExecute} />,
  ),
  card(
    "t2e-plan",
    (source) => parseBlock(planSchema, source),
    (plan, { sessionId, messageId, canExecute }) => (
      <ChatPlan
        botId={plan.botId}
        planId={plan.planId}
        sessionId={sessionId}
        messageId={messageId}
        canExecute={canExecute}
      />
    ),
  ),
  card(
    "t2e-handoff",
    (source) => parseBlock(handoffSchema, source).botId,
    (botId) => <ChatHandoff botId={botId} />,
  ),
  card(
    "t2e-git",
    (source) => parseBlock(gitCardSchema, source),
    (git, { sessionId, canExecute }) => (
      <ChatGit card={git} sessionId={sessionId} canExecute={canExecute} />
    ),
  ),
  card(
    "t2e-pr-stack",
    (source) => parseBlock(prStackSchema, source),
    (stack, { sessionId, canExecute }) => (
      <ChatPrStack card={stack} sessionId={sessionId} canExecute={canExecute} />
    ),
  ),
  card("t2e-addon", asText, (source) => <ChatAddonBlock source={source} />),
  card("t2e-chrome-import", asText, (_, { projectId, canExecute }) =>
    canExecute ? <ChromeImport org={botOwner(projectId)} language={displayLanguage()} /> : null,
  ),
  card("t2e-browser-request", asText, (source, { projectId, sessionId, canExecute }) =>
    canExecute ? (
      <BrowserRequestCard
        source={source}
        org={botOwner(projectId)}
        language={displayLanguage()}
        projectId={projectId}
        sessionId={sessionId}
      />
    ) : null,
  ),
  card("t2e-storage", storageTicket, (ticket, { sessionId, canExecute }) => (
    <ChatStorage ticket={ticket} sessionId={sessionId} canExecute={canExecute} />
  )),
  card(
    "t2e-workflow",
    (source) => parseBlock(workflowBlock, source),
    (block, { sessionId, projectId, canExecute }) =>
      "id" in block ? (
        <WorkflowCard
          id={block.id}
          thread={sessionId}
          projectId={projectId}
          canExecute={canExecute}
        />
      ) : (
        <SavedWorkflow id={block.flow} org={block.org} thread={sessionId} projectId={projectId} />
      ),
  ),
  card("t2e-confirm", confirmTicketId, (ticket, { canExecute }) => (
    <ChatConfirm ticket={ticket} canExecute={canExecute} />
  )),
  card("t2e-connector-draft", connectorDraftId, (id, { canExecute }) => (
    <ChatConnectorDraft id={id} canExecute={canExecute} />
  )),
  card("t2e-addon-draft", addonDraftId, (id, { canExecute }) => (
    <ChatAddonDraft id={id} canExecute={canExecute} />
  )),
  card(
    "t2e-permission",
    (source) => parseBlock(permissionSchema, source),
    () => <ChatPermission />,
  ),
];

const byLanguage = new Map(CHAT_CARDS.map((entry) => [entry.language, entry]));

export function chatCard(language: string): ChatCard | undefined {
  return byLanguage.get(language);
}
