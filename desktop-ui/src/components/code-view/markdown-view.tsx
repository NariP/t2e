import { splitFrontMatter } from "@/lib/page-view";
import { ChatMarkdown } from "../chat-blocks/markdown";

const DOCUMENT = [
  "markdown mx-auto max-w-[820px] [&>:first-child]:mt-0!",
  "[&_:is(h1,h2,h3)]:mt-6! [&_:is(h1,h2,h3)]:leading-snug!",
  "[&_h1]:text-2xl! [&_h2]:text-xl! [&_h3]:text-base!",
  "[&_table]:block! [&_table]:overflow-x-auto [&_:is(th,td):not([style])]:text-left!",
  "[&_:is(th,td)]:px-3! [&_:is(th,td)]:break-keep [&_:is(th,td)]:[overflow-wrap:break-word]!",
  "[&_blockquote]:my-3 [&_blockquote]:border-l-[3px] [&_blockquote]:border-border",
  "[&_blockquote]:pl-3.5 [&_blockquote]:text-muted-foreground",
  "[&_.media-thumb-frame]:h-auto! [&_.media-thumb-frame>:is(img,video)]:h-auto!",
  "[&_.media-thumb-frame>:is(img,video)]:max-w-full!",
].join(" ");

export function MarkdownView({
  sessionId,
  projectId,
  path,
  text,
  onFile,
}: {
  sessionId?: string;
  projectId: string;
  path: string;
  text: string;
  onFile: (file: { path: string; line?: number }) => void;
}) {
  const { front, body } = splitFrontMatter(text);
  return (
    <div key={path} className="min-h-0 flex-1 overflow-auto px-5 py-4">
      <article className={DOCUMENT}>
        {front && <pre>{front}</pre>}
        <ChatMarkdown
          text={body}
          projectId={projectId}
          sessionId={sessionId}
          canExecute={false}
          assistant={false}
          filePath={path}
          onFile={onFile}
        />
      </article>
    </div>
  );
}
