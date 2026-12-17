import { mediaKind } from "@/lib/creative-media";
import { MediaThumb } from "../media-thumbs";
import { Switch } from "../ui/switch";
import { ChatMarkdown } from "./markdown";

export type Output = { digest: string; name: string };
export type Result = { id: string; outputs?: Output[]; result?: unknown; output?: string };

export function lines(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (Array.isArray(value)) return value.map(lines).filter(Boolean).join("\n");
  if (typeof value !== "object") return String(value);
  return Object.entries(value)
    .map(([name, item]) => {
      const text = lines(item);
      return text && `${name}: ${text}`;
    })
    .filter(Boolean)
    .join("\n");
}

export function OutputThumb({
  id,
  file,
  thread,
  projectId,
}: { id: string; file: Output; thread: string; projectId: string }) {
  const kind = mediaKind(file.name);
  if (!kind) return <span>{file.name}</span>;
  const { name, digest } = file;
  return (
    <MediaThumb item={{ id, kind, name, projectId, sessionId: thread, attachmentId: digest }} />
  );
}

export function Results({
  rows,
  thread,
  projectId,
}: { rows: Result[]; thread: string; projectId: string }) {
  return (
    <div className="flex flex-col gap-2" aria-label="결과">
      <div className="flex flex-wrap gap-2">
        {rows.flatMap((row) =>
          (row.outputs ?? []).map((file) => (
            <OutputThumb
              key={`${row.id}:${file.digest}`}
              id={`${row.id}:${file.digest}`}
              file={file}
              thread={thread}
              projectId={projectId}
            />
          )),
        )}
      </div>
      {rows.map((row) => {
        const text = lines(row.result ?? row.output).trim();
        if (!text) return null;
        return (
          <ChatMarkdown
            key={row.id}
            text={text}
            projectId={projectId}
            sessionId={thread}
            canExecute={false}
            assistant
          />
        );
      })}
    </div>
  );
}

export function AutoSwitch({
  auto,
  disabled,
  onChange,
}: { auto: boolean; disabled: boolean; onChange: (auto: boolean) => void }) {
  return (
    <div className="flex items-center gap-2">
      <Switch label="오토모드" checked={auto} disabled={disabled} onChange={onChange} />
      <span>오토모드</span>
    </div>
  );
}
