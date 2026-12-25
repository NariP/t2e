import { type Text, useText } from "@/features/organizations/language";
import { withKeys } from "@/lib/keys";
import type { Approval } from "@/lib/workspace";
import { useState } from "react";
import { OperationBadge } from "./operation-badge";
import { Button } from "./ui/button";
import "./approval-content.css";

type Presentation = NonNullable<Approval["presentation"]>;
type Block = Presentation["blocks"][number];
const visible = (b: Block) => b.kind === "command" || b.kind === "message" || b.kind === "amount";

function summary(t: Text, blocks: Block[]) {
  const lines = new Map<string, number>();
  for (const block of blocks) {
    if (block.kind !== "code") continue;
    const count = block.body.trimEnd().split("\n").length;
    lines.set(block.label, (lines.get(block.label) ?? 0) + count);
  }
  const code = Array.from(lines, ([label, count]) =>
    count === 1
      ? t("{label} 1 line", "{label} 1줄", { label })
      : t("{label} {count} lines", "{label} {count}줄", { label, count }),
  );
  const inputs = blocks.filter((b) => b.kind === "input").length;
  const inputLine =
    inputs === 1
      ? t("1 input", "입력 1개")
      : t("{count} inputs", "입력 {count}개", { count: inputs });
  return [...code, inputs > 0 && inputLine].filter(Boolean).join(" · ");
}

function ValueBlock({ block }: { block: Block }) {
  const t = useText();
  const [full, setFull] = useState(false);
  const { label, body } = block;
  const preview = Array.from(body.split("\n", 5).join("\n")).slice(0, 240).join("");
  const canExpand = visible(block) && preview.length < body.length;
  const clipped = canExpand && !full;
  return (
    <div className="approval-value">
      <span>{label}</span>
      <pre dir="auto">{clipped ? `${preview}…` : body}</pre>
      {canExpand && (
        <Button variant="outline" size="xs" aria-expanded={full} onClick={() => setFull(!full)}>
          {full ? t("Collapse", "접기") : t("Show more", "더 보기")}
        </Button>
      )}
    </div>
  );
}

function Blocks({ blocks }: { blocks: Block[] }) {
  return withKeys(blocks, (b) => b.label).map(({ item, key }) => (
    <ValueBlock key={key} block={item} />
  ));
}

function PlanSteps({ steps }: { steps: NonNullable<Presentation["steps"]> }) {
  return (
    <ol className="approval-steps m-0 grid list-decimal gap-1 pl-5">
      {withKeys(steps, (s) => `${s.summary}:${s.target}`).map(({ key, item }) => (
        <li key={key}>
          <span>{item.summary}</span>{" "}
          <bdi className="text-muted-foreground text-xs">{item.target}</bdi>
          {item.caution && <b className="block text-destructive text-xs">{item.caution}</b>}
        </li>
      ))}
    </ol>
  );
}

function Preview({ data }: { data: Presentation }) {
  const t = useText();
  const folded = data.blocks.filter((b) => !visible(b));
  return (
    <div className="approval-preview">
      <p>{data.reason}</p>
      {data.unverified && <b>{t("Couldn't verify the target", "대상을 확인할 수 없어요")}</b>}
      {data.targets.length > 0 && (
        <dl>
          {withKeys(data.targets, (target) => target.label).map(({ item, key }) => (
            <div key={key}>
              <dt>{item.label}</dt>
              <dd>
                <bdi>{item.value}</bdi>
              </dd>
            </div>
          ))}
        </dl>
      )}
      {data.task && (
        <p className="approval-description approval-task">
          <span>{t("Task", "작업")}</span> {data.task}
        </p>
      )}
      {data.description && (
        <p className="approval-description">
          <span>{t("What it does", "하는 일")}</span> {data.description}
        </p>
      )}
      {data.steps && data.steps.length > 0 && <PlanSteps steps={data.steps} />}
      <Blocks blocks={data.blocks.filter(visible)} />
      {folded.length > 0 && (
        <details open={data.expanded}>
          <summary>
            {t("Details", "자세히")} · {summary(t, folded)}
          </summary>
          <Blocks blocks={folded} />
        </details>
      )}
    </div>
  );
}

export function ApprovalContent({ approval }: { approval: Approval }) {
  const data = approval.presentation;
  const title = data?.title || approval.title;
  return (
    <>
      <strong>{title}</strong>
      {approval.operation && <OperationBadge operation={approval.operation} />}
      {data && <Preview key={approval.id} data={data} />}
      {!data && approval.details && <pre>{approval.details}</pre>}
    </>
  );
}
