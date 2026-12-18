import type { FlowStep } from "@/features/artifacts/author";
import { stepText } from "./addon-draft.ts";

export type FlowPicture = { source: string; nodes: Map<string, string>; steps: FlowStep[] };
type Exit = { from: string; label?: string };

const WIDE: Record<string, string> = {
  '"': "＂",
  "#": "＃",
  ";": "；",
  "<": "＜",
  ">": "＞",
  "`": "｀",
  "&": "＆",
  "\\": "＼",
};
const escaped = (text: string) =>
  Array.from(text.replace(/\s+/gu, " ").trim())
    .slice(0, 60)
    .map((c) => WIDE[c] ?? c)
    .join("");

function shape(step: FlowStep, label: string) {
  if (step.if || step.repeat) return `{"${label}"}`;
  if (step.ask || step.check) return `[/"${label}"/]`;
  return `["${label}"]`;
}

export function flowPicture(steps: FlowStep[]): FlowPicture {
  const lines = ["flowchart TD", 'begin(["시작"])'];
  const nodes = new Map<string, string>();
  const all: FlowStep[] = [];
  const join = (exits: Exit[], to: string) => {
    for (const { from, label } of exits)
      lines.push(label ? `${from} -->|${label}| ${to}` : `${from} --> ${to}`);
  };
  const walk = (list: FlowStep[], entry: Exit[]): Exit[] => {
    let exits = entry;
    for (const step of list) {
      const node = `n${all.length}`;
      all.push(step);
      nodes.set(node, step.id);
      lines.push(`${node}${shape(step, escaped(`${step.id}: ${stepText(step)}`))}`);
      join(exits, node);
      if (step.if) {
        const yes = walk(step.then ?? [], [{ from: node, label: "예" }]);
        const no = walk(step.else ?? [], [{ from: node, label: "아니요" }]);
        exits = [...yes, ...no];
      } else if (step.repeat) {
        join(walk(step.steps ?? [], [{ from: node, label: "예" }]), node);
        exits = [{ from: node, label: "아니요" }];
      } else exits = [{ from: node }];
    }
    return exits;
  };
  const last = walk(steps, [{ from: "begin" }]);
  lines.push('finish(["끝"])');
  join(last, "finish");
  return { source: lines.join("\n"), nodes, steps: all };
}
