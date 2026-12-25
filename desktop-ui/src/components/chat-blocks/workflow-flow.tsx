import type { FlowStep } from "@/features/artifacts/author";
import { type Text, useText } from "@/features/organizations/language";
import { stepText } from "@/lib/addon-draft";
import { attempt } from "@/lib/attempt";
import {
  diagramTheme,
  inDiagramTurn,
  renderDiagram,
  watchDiagramTheme,
} from "@/lib/diagram-render";
import { flowPicture } from "@/lib/flow-diagram";
import { Workflow } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "../ui/button";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "../ui/dialog";
import { ErrorLine } from "../ui/error-line";
import { CodeFold, lines } from "./workflow-parts";

export type Mark = "now" | "done" | "failed" | "skipped";
type Detail = { input?: unknown; result?: unknown; error?: string; plan?: unknown };
type Flow = { title: string; steps: FlowStep[] };

const MARKS: Record<Mark, { sign: string; color: string }> = {
  now: { sign: "▶", color: "var(--brand)" },
  done: { sign: "✓", color: "var(--status-success)" },
  failed: { sign: "✕", color: "var(--destructive)" },
  skipped: { sign: "–", color: "var(--muted-foreground)" },
};
const markLabels = (t: Text): Record<Mark, string> => ({
  now: t("Now", "지금"),
  done: t("Done", "끝남"),
  failed: t("Failed", "실패"),
  skipped: t("Skipped", "건너뜀"),
});
const SVG = "http://www.w3.org/2000/svg";

function nodeName(element: Element) {
  return element.id.match(/flowchart-(n\d+)-\d+$/u)?.[1] ?? "";
}

function paint(node: SVGGElement, mark: Mark | undefined, round: string | undefined) {
  const text = [mark && MARKS[mark].sign, round].filter(Boolean).join(" ");
  if (node.dataset.mark === text) return;
  node.dataset.mark = text;
  node.querySelector("[data-flow-mark]")?.remove();
  const outline = node.querySelector<SVGElement>("rect,polygon,path");
  outline?.style.setProperty("stroke", mark ? MARKS[mark].color : "");
  outline?.style.setProperty("stroke-width", mark === "now" ? "3px" : "");
  if (!text) return;
  const box = (node as SVGGraphicsElement).getBBox?.();
  const sign = document.createElementNS(SVG, "text");
  sign.setAttribute("data-flow-mark", mark ?? "round");
  const { x = 0, y = 0, width = 0, height = 0 } = box ?? {};
  const slanted = node.dataset.shape === "condition";
  sign.setAttribute("x", String(x + width * (slanted ? 0.9 : 1)));
  sign.setAttribute("y", String(y + (slanted ? height * 0.25 : -4)));
  sign.setAttribute("text-anchor", "end");
  sign.style.fill = mark ? MARKS[mark].color : "currentColor";
  sign.style.fontSize = "14px";
  sign.style.fontWeight = "700";
  sign.textContent = text;
  node.append(sign);
}

function FlowPicture({
  steps,
  marks,
  rounds,
  select,
}: {
  steps: FlowStep[];
  marks: Record<string, Mark>;
  rounds: Record<string, string>;
  select: (step: FlowStep) => void;
}) {
  const t = useText();
  const host = useRef<HTMLDivElement>(null);
  const picture = useMemo(() => flowPicture(steps, t), [steps, t]);
  const [theme, setTheme] = useState(diagramTheme);
  const [drawn, setDrawn] = useState(0);
  const [problem, setProblem] = useState<unknown>(null);
  useEffect(() => watchDiagramTheme(() => setTheme(diagramTheme())), []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: 테마가 바뀌면 같은 그림을 새 색으로 다시 그린다
  useEffect(() => {
    let alive = true;
    void inDiagramTurn(() =>
      attempt(async () => {
        if (!alive) return;
        const [svg = ""] = await renderDiagram([picture.source]);
        const root = new DOMParser().parseFromString(svg, "image/svg+xml").documentElement;
        if (!alive || !host.current) return;
        host.current.replaceChildren(document.importNode(root, true));
        for (const node of host.current.querySelectorAll<SVGGElement>("g.node")) {
          const id = picture.nodes.get(nodeName(node));
          if (!id) continue;
          node.dataset.step = id;
          const step = picture.steps.find((item) => item.id === id);
          if (step?.if || step?.repeat) node.dataset.shape = "condition";
          node.setAttribute("role", "button");
          node.setAttribute("tabindex", "0");
          node.style.cursor = "pointer";
        }
        setProblem(null);
        setDrawn((count) => count + 1);
      }, setProblem),
    );
    return () => {
      alive = false;
    };
  }, [picture, theme]);
  useEffect(() => {
    if (!drawn) return;
    for (const node of host.current?.querySelectorAll<SVGGElement>("g.node[data-step]") ?? []) {
      const id = node.dataset.step ?? "";
      const mark = marks[id];
      paint(node, mark, rounds[id]);
      node.setAttribute(
        "aria-label",
        [id, mark && markLabels(t)[mark]].filter(Boolean).join(" · "),
      );
    }
  }, [drawn, marks, rounds, t]);
  const choose = (target: EventTarget) => {
    const id = (target as Element).closest<SVGGElement>("g.node[data-step]")?.dataset.step;
    const step = picture.steps.find((item) => item.id === id);
    if (step) select(step);
  };
  return (
    <>
      {!drawn && !problem && <output>{t("Drawing the flowchart…", "순서도를 그리는 중…")}</output>}
      <div
        ref={host}
        className="flex justify-center [&_svg]:h-auto [&_svg]:max-w-full"
        role="group"
        aria-label={t("Flowchart", "순서도")}
        onClick={(event) => choose(event.target)}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") choose(event.target);
        }}
      />
      <ErrorLine
        failed={t("Couldn't draw the flowchart.", "순서도를 그리지 못했어요.")}
        error={problem}
      />
    </>
  );
}

function StepDetail({
  step,
  read,
  ask,
}: {
  step: FlowStep;
  read?: (step: string) => Promise<{ rows: Detail[] }>;
  ask?: (text: string) => void;
}) {
  const t = useText();
  const [rows, setRows] = useState<Detail[]>([]);
  const [problem, setProblem] = useState<unknown>(null);
  useEffect(() => {
    let alive = true;
    if (read)
      void attempt(async () => {
        const next = await read(step.id);
        if (alive) setRows(next.rows);
      }, setProblem);
    return () => {
      alive = false;
    };
  }, [read, step.id]);
  return (
    <section
      ref={(element) => element?.scrollIntoView?.({ block: "nearest" })}
      className="flex flex-col gap-2 rounded-lg border p-3 text-sm"
      aria-label={t("Step details", "단계 내용")}
    >
      <div className="flex items-center gap-2">
        <strong className="min-w-0 flex-1 truncate">{step.id}</strong>
        {ask && (
          <Button size="sm" variant="outline" onClick={() => ask(step.id)}>
            {t("Fix this step", "이 단계 고치기")}
          </Button>
        )}
      </div>
      <p>{stepText(step, t)}</p>
      {step.input && <pre className="whitespace-pre-wrap font-sans">{lines(step.input)}</pre>}
      {step.code?.source && <CodeFold title={t("Code", "코드")} source={step.code.source} />}
      {rows.map((row, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: 한 번 읽은 결과라 순서가 바뀌지 않는다
        <div key={index} className="border-t pt-2">
          {row.error && <CodeFold title={t("Error", "오류")} source={row.error} open />}
          {row.result !== undefined && (
            <pre className="whitespace-pre-wrap font-sans">
              {t("Result", "결과")} · {lines(row.result)}
            </pre>
          )}
          {row.input !== undefined && (
            <details>
              <summary className="cursor-pointer">{t("Input", "넣은 값")}</summary>
              <pre className="whitespace-pre-wrap font-sans">{lines(row.input)}</pre>
            </details>
          )}
        </div>
      ))}
      <ErrorLine
        failed={t("Couldn't read the step result.", "단계 결과를 읽지 못했어요.")}
        error={problem}
      />
    </section>
  );
}

const NO_MARKS: Record<string, Mark> = {};
const NO_ROUNDS: Record<string, string> = {};

export function FlowView({
  steps,
  marks = NO_MARKS,
  rounds = NO_ROUNDS,
  read,
  ask,
}: {
  steps: FlowStep[];
  marks?: Record<string, Mark>;
  rounds?: Record<string, string>;
  read?: (step: string) => Promise<{ rows: Detail[] }>;
  ask?: (text: string) => void;
}) {
  const [selected, setSelected] = useState<FlowStep | null>(null);
  return (
    <div className="flex min-h-0 flex-col gap-3">
      <FlowPicture steps={steps} marks={marks} rounds={rounds} select={setSelected} />
      {selected && (
        <StepDetail
          key={`${selected.id}:${marks[selected.id] ?? ""}`}
          step={selected}
          read={read}
          ask={ask}
        />
      )}
    </div>
  );
}

export function FlowButton({
  title,
  load,
  ...view
}: {
  title: string;
  load: () => Promise<Flow>;
  marks?: Record<string, Mark>;
  rounds?: Record<string, string>;
  read?: (step: string) => Promise<{ rows: Detail[] }>;
  ask?: (text: string) => void;
}) {
  const t = useText();
  const [open, setOpen] = useState(false);
  const [flow, setFlow] = useState<Flow | null>(null);
  const [problem, setProblem] = useState<unknown>(null);
  const change = (next: boolean) => {
    setOpen(next);
    if (!next) return;
    setProblem(null);
    void attempt(async () => setFlow(await load()), setProblem);
  };
  const { ask } = view;
  return (
    <Dialog open={open} onOpenChange={change}>
      <DialogTrigger asChild>
        <Button size="sm" variant="ghost">
          <Workflow /> {t("Flowchart", "순서도")}
        </Button>
      </DialogTrigger>
      <DialogContent
        className="max-h-[88dvh] overflow-y-auto sm:max-w-3xl"
        closeLabel={t("Close", "닫기")}
      >
        <DialogTitle>{title}</DialogTitle>
        {flow && (
          <FlowView
            {...view}
            steps={flow.steps}
            ask={
              ask &&
              ((step) => {
                setOpen(false);
                ask(step);
              })
            }
          />
        )}
        <ErrorLine
          failed={t("Couldn't open the flowchart.", "순서도를 열지 못했어요.")}
          error={problem}
        />
      </DialogContent>
    </Dialog>
  );
}

export function SavedFlow({
  load,
  ask,
}: { load: () => Promise<Flow>; ask?: (text: string) => void }) {
  const t = useText();
  const [flow, setFlow] = useState<Flow | null>(null);
  const [problem, setProblem] = useState<unknown>(null);
  useEffect(() => {
    let alive = true;
    void attempt(async () => {
      const next = await load();
      if (alive) setFlow(next);
    }, setProblem);
    return () => {
      alive = false;
    };
  }, [load]);
  return (
    <section className="chat-block flex flex-col gap-2 rounded-xl border p-3 text-sm [&_p]:m-0!">
      <strong>{flow?.title ?? t("Flowchart", "순서도")}</strong>
      {flow && <FlowView steps={flow.steps} ask={ask} />}
      <ErrorLine
        failed={t("Couldn't read the flowchart.", "순서도를 읽지 못했어요.")}
        error={problem}
      />
    </section>
  );
}
