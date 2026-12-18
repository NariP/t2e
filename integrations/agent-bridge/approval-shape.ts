export type ApprovalBlock = {
  kind: "code" | "command" | "message" | "amount" | "input";
  label: string;
  body: string;
};
export type PlanStep = { summary: string; target: string; caution?: string };
export type ApprovalPresentation = {
  title: string;
  reason: string;
  description?: string;
  task?: string;
  runGrant?: string;
  steps?: PlanStep[];
  targets: { label: string; value: string }[];
  blocks: ApprovalBlock[];
  expanded: boolean;
  unverified?: boolean;
};
