import { ErrorLine } from "@/components/ui/error-line";
import { useText } from "@/features/organizations/language";
import { attemptSync } from "@/lib/attempt";
import { blockLanguage } from "@/lib/chat-blocks";
import { fileReference, showInCodeView } from "@/lib/code-view";
import { fileMedia, mediaReference, writtenMedia } from "@/lib/creative-media";
import { parseEarlyAnswer } from "@/lib/early-answer";
import { linkedFile } from "@/lib/file-reference";
import { isLiveId } from "@/lib/live-reply";
import { besideFile } from "@/lib/page-view";
import { streamingMarkdown } from "@/lib/streaming-markdown";
import {
  Children,
  Component,
  type ReactNode,
  isValidElement,
  memo,
  useCallback,
  useMemo,
} from "react";
import ReactMarkdown, { defaultUrlTransform } from "react-markdown";
import remarkGfm from "remark-gfm";
import { ChatLink } from "../chat-link";
import { MediaPreviewButton } from "../media-preview";
import { MediaGallery, MediaThumb } from "../media-thumbs";
import { CheckMark } from "../ui/checkbox";
import { Pressable } from "../ui/rows";
import { useWorkbench } from "../workbench";
import { type BlockContext, type DrawCard, chatCard } from "./cards";
import { EarlyAnswerCard } from "./early-answer";
import { reviewDecisionText } from "./review-decision";
import "./styles.css";
function BlockFailed() {
  const t = useText();
  return (
    <ErrorLine>
      {t(
        "Couldn't load the block. Open the chat again.",
        "블록을 불러오지 못했어요. 대화를 다시 열어 주세요.",
      )}
    </ErrorLine>
  );
}
class BlockBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? <BlockFailed /> : this.props.children;
  }
}

function Unreadable({ source }: { source: string }) {
  const t = useText();
  return (
    <div className="chat-block">
      <output>
        {t(
          "The block is still being written or its format needs checking.",
          "블록 작성 중이거나 형식을 확인해야 해요.",
        )}
      </output>
      <details>
        <summary>{t("View source", "원문 보기")}</summary>
        <pre>{source}</pre>
      </details>
    </div>
  );
}

function readCard(language: string, source: string): DrawCard | null {
  const card = chatCard(language);
  if (!card) return null;
  return attemptSync(
    () => card.read(source),
    () => () => <Unreadable source={source} />,
  );
}

function Block({ draw, source, ...context }: BlockContext & { draw: DrawCard; source: string }) {
  return attemptSync(
    () => draw(context),
    () => <Unreadable source={source} />,
  );
}
type FileTarget = { path: string; line?: number };
function FileLink({
  file,
  open,
  children,
}: { file: FileTarget; open: (file: FileTarget) => void; children?: ReactNode }) {
  const t = useText();
  return (
    <Pressable
      type="button"
      className="file-ref"
      title={t("View in code", "코드에서 보기")}
      onClick={() => open(file)}
    >
      {children}
    </Pressable>
  );
}
function linkUrl(url: string) {
  const localRoot = url.startsWith("/") && !url.startsWith("//");
  const localMedia =
    /^file:/i.test(url) && (mediaReference(url, "", "") !== null || linkedFile(url) !== null);
  return localRoot || localMedia ? url : defaultUrlTransform(url);
}
const MarkdownBlock = memo(function MarkdownBlock({
  text,
  components,
}: {
  text: string;
  components: NonNullable<React.ComponentProps<typeof ReactMarkdown>["components"]>;
}) {
  return (
    <ReactMarkdown urlTransform={linkUrl} remarkPlugins={[remarkGfm]} components={components}>
      {text}
    </ReactMarkdown>
  );
});
function LiveBlocks({ text, components }: React.ComponentProps<typeof MarkdownBlock>) {
  let offset = 0;
  return streamingMarkdown(text).map((chunk) => {
    const start = offset;
    offset += chunk.length;
    return <MarkdownBlock key={start} text={chunk} components={components} />;
  });
}
export function ChatMarkdown({
  text,
  projectId,
  sessionId = "",
  messageId = "",
  canExecute,
  assistant,
  filePath = "",
  onFile,
}: {
  text: string;
  projectId: string;
  sessionId?: string;
  messageId?: string;
  canExecute: boolean;
  assistant: boolean;
  filePath?: string;
  onFile?: (file: FileTarget) => void;
}) {
  const t = useText();
  const { open } = useWorkbench();
  const openFile = useCallback(
    (ref: FileTarget) => {
      if (onFile) return onFile(ref);
      showInCodeView({ sessionId, ...ref, tab: "files" });
      open("changes");
    },
    [sessionId, open, onFile],
  );
  const target = useCallback(
    (href: string | undefined, name: string, kind?: "image") => {
      if (!href) return { item: null, file: null };
      const beside = filePath ? besideFile(filePath, href) : null;
      if (beside) {
        const item = fileMedia(beside.path, projectId, sessionId);
        return { item, file: item ? null : beside };
      }
      const item = mediaReference(href, projectId, name, kind, sessionId);
      return { item, file: item ? null : linkedFile(href) };
    },
    [filePath, projectId, sessionId],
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
        const { item, file } = target(href, typeof children === "string" ? children : "");
        if (file)
          return (
            <FileLink file={file} open={openFile}>
              {children}
            </FileLink>
          );
        return item ? (
          <MediaPreviewButton item={item}>{children}</MediaPreviewButton>
        ) : (
          <ChatLink href={href} projectId={projectId} sessionId={sessionId}>
            {children}
          </ChatLink>
        );
      },
      img: ({ src, alt }: { src?: string; alt?: string }) => {
        const { item, file } = target(src, alt || t("Image", "이미지"), "image");
        if (file)
          return (
            <FileLink file={file} open={openFile}>
              {alt || file.path}
            </FileLink>
          );
        if (!item)
          return (
            <span>{alt || t("Check the image address.", "이미지 주소를 확인해 주세요.")}</span>
          );
        if (item.path) return <MediaThumb item={item} />;
        return (
          <MediaPreviewButton item={item}>
            <img src={src} alt={alt || t("Image", "이미지")} loading="lazy" />
          </MediaPreviewButton>
        );
      },
      input: ({ checked }: { checked?: boolean }) => <CheckMark checked={!!checked} />,
      code: ({ children, className }: { children?: ReactNode; className?: string }) => {
        const written = !className && sessionId && typeof children === "string" ? children : "";
        const media = writtenMedia(written, projectId, sessionId);
        if (media)
          return (
            <MediaPreviewButton item={media} className="file-ref">
              <code>{children}</code>
            </MediaPreviewButton>
          );
        const ref = fileReference(written);
        return ref ? (
          <Pressable
            type="button"
            className="file-ref"
            title={t("View in code", "코드에서 보기")}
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
        if (isValidElement<{ className?: string; children?: ReactNode }>(code)) {
          const language = blockLanguage(code.props.className?.replace(/^language-/, "") || "");
          const source = String(code.props.children || "").trimEnd();
          const drawable = assistant || (!!filePath && language === "mermaid");
          const draw = drawable ? readCard(language, source) : null;
          if (draw)
            return (
              <BlockBoundary>
                <Block
                  draw={draw}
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
    [assistant, projectId, sessionId, messageId, canExecute, filePath, openFile, target, t],
  );
  const decision = !assistant && !filePath && reviewDecisionText(t, text);
  if (decision) return <p>{decision}</p>;
  const early = assistant ? parseEarlyAnswer(text) : null;
  if (early) {
    return <EarlyAnswerCard data={early} />;
  }
  return (
    <>
      {assistant && isLiveId(messageId) ? (
        <LiveBlocks text={text} components={components} />
      ) : (
        <MarkdownBlock text={text} components={components} />
      )}
      {assistant && !isLiveId(messageId) && (
        <MediaGallery text={text} projectId={projectId} sessionId={sessionId} />
      )}
    </>
  );
}
