import { invoke } from "@tauri-apps/api/core";
import { selectConnectorKey } from "../organizations/connector-keys";
import type { Artifact, ArtifactContext } from "./author";
import { library } from "./client";
export type SkillGuard = { thread: string; route: string; skillRevision: string };
type Receipt = {
  completed: number;
  total: number;
  results: unknown[];
  failedStep?: number;
  error?: string;
};
type Preview = {
  ticket: string;
  runId: string;
  steps: {
    title: string;
    operation: string;
    endpoint: string;
    account: string | null;
    input: unknown;
  }[];
};
export async function reviewScript(
  item: Artifact,
  context: ArtifactContext,
  inputs: unknown,
  entry?: string,
  routeGuard?: SkillGuard,
) {
  const doc = entry ? item.bundle.files[entry] : undefined;
  const calls = entry && doc?.type === "steps" ? doc.calls : item.bundle.manifest.calls;
  if (!calls?.length)
    throw Error("Assign a connector action to each step before running the script.");
  if (!inputs || typeof inputs !== "object" || Array.isArray(inputs))
    throw Error("Script inputs must be a JSON object.");
  const connectors = await library.list(context);
  const accounts: Record<string, string> = {};
  for (const id of new Set(calls.map((c) => c.connector))) {
    const target = connectors.find((c) => c.id === id);
    if (!target?.bundle.manifest.baseUrl)
      throw Error("A referenced connector is outside this scope.");
    const m = target.bundle.manifest;
    const key = await selectConnectorKey(
      id,
      context.organization,
      target.bundle.manifest.baseUrl,
      !!m.requiresAuth,
    );
    if (key.kind === "ready") accounts[id] = key.id;
    else if (key.kind !== "anonymous")
      throw Error(`Choose an available account for ${m.name} in the connector settings.`);
  }
  const args = {
    id: item.id,
    revision: item.revision,
    context,
    inputs,
    accounts,
    entry,
    routeGuard,
  };
  const { steps, ticket, runId } = await invoke<Preview>("artifact_script", {
    request: { op: "review", ...args },
  });
  const execute = () =>
    invoke<Receipt>("artifact_script", { request: { op: "run", ...args, ticket, runId } });
  return {
    execute,
    text: steps
      .map(
        (step, i) =>
          `${i + 1}. ${step.title} · ${step.operation} · ${step.endpoint}${step.account ? ` · ${step.account}` : ""}${step.input === null ? "" : `\n${JSON.stringify(step.input)}`}`,
      )
      .join("\n"),
    label: "Run reviewed steps",
    run: async () => {
      const r = await execute();
      return [
        `Completed ${r.completed} of ${r.total} steps.`,
        r.error && `Step ${r.failedStep}: ${r.error}`,
        JSON.stringify(r.results, null, 2),
      ]
        .filter(Boolean)
        .join("\n");
    },
  };
}
