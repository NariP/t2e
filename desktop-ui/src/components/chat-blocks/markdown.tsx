import { ErrorLine } from "@/components/ui/error-line";
import { attemptSync } from "@/lib/attempt";
import { blockLanguage } from "@/lib/chat-blocks";
import { fileReference, showInCodeView } from "@/lib/code-view";
import { mediaReference, writtenMedia } from "@/lib/creative-media";
import { parseEarlyAnswer } from "@/lib/early-answer";
import { linkedFile } from "@/lib/file-reference";
import { isLiveId } from "@/lib/live-reply";
import { Children, Component, type ReactNode, isValidElement, useCallback, useMemo } from "react";
import ReactMarkdown, { defaultUrlTransform } from "react-markdown";
import remarkGfm from "remark-gfm";
import { ChatLink } from "../chat-link";
import { MediaPreviewButton } from "../media-preview";
import { MediaGallery, MediaThumb } from "../media-thumbs";
import { Pressable } from "../ui/rows";
import { useWorkbench } from "../workbench";
import { type BlockContext, type DrawCard, chatCard } from "./cards";
import { EarlyAnswerCard } from "./early-answer";
import "./styles.css";
class BlockBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? (
      <ErrorLine>블록을 불러오지 못했어요. 대화를 다시 열어 주세요.</ErrorLine>
    ) : (
      this.props.children
    );
  }
}

function Unreadable({ source }: { source: string }) {
  return (
    <div className="chat-block">
      <output>블록 작성 중이거나 형식을 확인해야 해요.</output>
      <details>
        <summary>원문 보기</summary>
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
  return (
    <Pressable type="button" className="file-ref" title="코드에서 보기" onClick={() => open(file)}>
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
          ? mediaReference(
              href,
              projectId,
              typeof children === "string" ? children : "",
              undefined,
              sessionId,
            )
          : null;
        const file = !item && href ? linkedFile(href) : null;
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
        const item = src
          ? mediaReference(src, projectId, alt || "이미지", "image", sessionId)
          : null;
        const file = !item && src ? linkedFile(src) : null;
        if (file)
          return (
            <FileLink file={file} open={openFile}>
              {alt || file.path}
            </FileLink>
          );
        if (!item) return <span>{alt || "이미지 주소를 확인해 주세요."}</span>;
        if (item.path) return <MediaThumb item={item} />;
        return (
          <MediaPreviewButton item={item}>
            <img src={src} alt={alt || "이미지"} loading="lazy" />
          </MediaPreviewButton>
        );
      },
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
          const draw = readCard(language, source);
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
    [assistant, projectId, sessionId, messageId, canExecute, openFile],
  );
  const early = assistant ? parseEarlyAnswer(text) : null;
  if (early) {
    return <EarlyAnswerCard data={early} />;
  }
  return (
    <>
      <ReactMarkdown urlTransform={linkUrl} remarkPlugins={[remarkGfm]} components={components}>
        {text}
      </ReactMarkdown>
      {assistant && !isLiveId(messageId) && (
        <MediaGallery text={text} projectId={projectId} sessionId={sessionId} />
      )}
    </>
  );
}
