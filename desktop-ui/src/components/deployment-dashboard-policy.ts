import type { Text } from "@/features/organizations/language";
import type { DashboardInventory, DashboardOverview } from "@/lib/ipc.generated";
import { z } from "zod";
import deployment from "../../../src-tauri/declarations/deployment-services.json" with {
  type: "json",
};
import { displayLanguage } from "../lib/error-text.ts";

const resource = z.looseObject({
  id: z.string(),
  name: z.string(),
  kind: z.string(),
  state: z.string(),
  health: z.string(),
  region: z.string(),
  updatedAt: z.string().nullable(),
  url: z.string(),
  detail: z.string(),
});
export const dashboardUi = deployment.ui;
export const allowedHosts = new Set(deployment.services.flatMap((s) => s.consoleHosts));
export const serviceTabs = () =>
  deployment.services.map((s) => ({ id: s.id, label: s.names[displayLanguage()] }));
export const isWorkflowService = (id: string) =>
  deployment.services.some((s) => s.id === id && s.inventory.strategy === "workflows");
export const hasReleases = (id: string) =>
  deployment.services.some((s) => s.id === id && s.ui.releases);
const labels: Record<string, { en: string; ko: string }> = dashboardUi.kinds;
export const kindLabel = (kind: string) => labels[kind]?.[displayLanguage()];

const workflow = z.looseObject({
  accountId: z.string(),
  repo: z.string(),
  workflowId: z.number(),
  reference: z.string(),
});
const deploymentLink = z.looseObject({
  id: z.string(),
  host: z.string(),
  label: z.string(),
  note: z.string(),
  server: z.string().nullish(),
  ...Object.fromEntries([[dashboardUi.linkKey, workflow.nullable()]]),
});
export function workflowTarget(target: DeploymentLink) {
  const value = workflow.safeParse(target[dashboardUi.linkKey]);
  return value.success ? value.data : undefined;
}
const inventory = z.object({
  rows: z.array(resource).default([]),
  deploymentLinks: z.array(deploymentLink).optional(),
  groups: z
    .array(
      z.looseObject({
        kind: z.string(),
        count: z.number().optional(),
        error: z.string().nullish(),
        limited: z.boolean().optional(),
      }),
    )
    .default([]),
  checkedAt: z.string().nullable().default(null),
  attemptedAt: z.string().nullable().default(null),
  error: z.string().nullish(),
  note: z.string().optional(),
  limited: z.boolean().optional(),
});
export function readSnapshot(reply: DashboardInventory) {
  return { ...reply, ...inventory.parse(reply) };
}
export type Resource = z.infer<typeof resource>;
export type DeploymentLink = z.infer<typeof deploymentLink>;
export type Snapshot = {
  account: DashboardInventory["account"];
  target: string;
  stale: boolean;
} & z.infer<typeof inventory>;
export type Overview = Pick<DashboardOverview, "org"> & { accounts: Snapshot[] };

export const moreInDashboard = (t: Text, count: number) =>
  count === 1
    ? t("1 more connection is in the dashboard.", "나머지 1개 연결은 대시보드에서 확인하세요.")
    : t(
        "{count} more connections are in the dashboard.",
        "나머지 {count}개 연결은 대시보드에서 확인하세요.",
        { count },
      );
