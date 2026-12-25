import { type Text, useText } from "@/features/organizations/language";
import { mediaKind } from "@/lib/creative-media";
import { MediaThumb } from "../media-thumbs";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { ChatMarkdown } from "./markdown";

export type Output = { digest?: string | null; name: string };
export type Result = { id: string; outputs?: Output[] | null; result?: unknown; output?: unknown };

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
  if (!kind || !file.digest) return <span>{file.name}</span>;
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
  const t = useText();
  return (
    <div className="flex flex-col gap-2" aria-label={t("Results", "결과")}>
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
  const t = useText();
  return (
    <div className="flex items-center gap-2">
      <Switch
        label={t("Auto mode", "오토모드")}
        checked={auto}
        disabled={disabled}
        onChange={onChange}
      />
      <span>{t("Auto mode", "오토모드")}</span>
    </div>
  );
}

export type StepItem = {
  id: string;
  error?: string;
  uncertain?: boolean;
  reason?: string;
  plan?: { tool?: string; input?: unknown; unknown?: string };
  result?: unknown;
};

export function CodeFold({
  title,
  source,
  open,
}: { title: string; source: string; open?: boolean }) {
  const t = useText();
  const count = source.split("\n").length;
  return (
    <details open={open}>
      <summary className="cursor-pointer">
        {title} · {count === 1 ? t("1 line", "1줄") : t("{count} lines", "{count}줄", { count })}
      </summary>
      <pre className="my-1 max-h-80 overflow-auto rounded-md bg-muted p-2 text-xs">{source}</pre>
    </details>
  );
}

function planned(t: Text, plan: NonNullable<StepItem["plan"]>) {
  if (plan.unknown !== undefined)
    return t(
      "An earlier step was skipped, so it's unclear which way to go. The test stopped here.",
      "앞 단계를 건너뛰어 어느 쪽으로 갈지 알 수 없어 시험을 여기서 멈췄어요.",
    );
  return `${t("Skipped", "건너뜀")} · ${plan.tool ?? ""} ${lines(plan.input)}`;
}

export function StepNote({
  name,
  item,
  test,
  disabled,
  resolve,
}: {
  name: string;
  item: StepItem;
  test: boolean;
  disabled: boolean;
  resolve: (again: boolean) => void;
}) {
  const t = useText();
  if (item.uncertain)
    return (
      <div className="flex flex-wrap items-center gap-2">
        <span>
          {name} ·{" "}
          {t(
            "No response came back. Check whether it worked",
            "응답을 받지 못했어요. 됐는지 봐 주세요",
          )}
        </span>
        {item.reason && <small className="text-muted-foreground">{item.reason}</small>}
        <Button size="sm" variant="outline" disabled={disabled} onClick={() => resolve(false)}>
          {t("It worked", "됐어요")}
        </Button>
        <Button size="sm" variant="outline" disabled={disabled} onClick={() => resolve(true)}>
          {t("Do it again", "다시 하기")}
        </Button>
      </div>
    );
  if (item.error) {
    const [first, ...log] = item.error.split("\n");
    return (
      <div>
        <p>
          {name} · {first}
        </p>
        {log.length > 0 && <CodeFold title={t("Log", "로그")} source={log.join("\n")} />}
      </div>
    );
  }
  if (item.plan)
    return (
      <p>
        {name} · {planned(t, item.plan)}
      </p>
    );
  if (test && item.result)
    return (
      <p>
        {name} · {lines(item.result)}
      </p>
    );
  return null;
}
