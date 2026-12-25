import { textError } from "@/lib/translation";
import { invoke } from "@tauri-apps/api/core";
import { create } from "zustand";
import type { Artifact, ArtifactContext } from "../artifacts/author";
import { library } from "../artifacts/client";
import { selectConnectorKey } from "../organizations/connector-keys";

export type AddonJob = {
  state: "running" | "done" | "failed";
  completed?: number;
  total?: number;
  results?: unknown[];
  error?: string;
};
const useJobs = create<Record<string, AddonJob>>(() => ({}));
export const addonJobKey = (addon: string, script: string, context: ArtifactContext) =>
  JSON.stringify([addon, script, context.org, context.projectId ?? null]);
export const useAddonJob = (key: string) => useJobs((state) => state[key]);
const put = (key: string, job: AddonJob) => useJobs.setState({ [key]: job });
const outOfScope = () =>
  textError((t) =>
    t(
      "This connector is not allowed in this organization or project, so it stopped before any outside call. Check where the connector may be used.",
      "이 조직·프로젝트에서 허용되지 않은 커넥터라 외부 호출 전에 멈췄어요. 커넥터 사용 범위를 확인해 주세요.",
    ),
  );

async function accountsFor(addon: Artifact, script: string, context: ArtifactContext) {
  const doc = addon.bundle.files[script];
  if (doc?.type !== "steps")
    throw textError((t) =>
      t("This action is not registered in this add-on.", "이 애드온에 등록된 동작이 아니에요."),
    );
  const accounts: Record<string, string> = {};
  for (const step of doc.calls ?? []) {
    const connector = await library.get(step.connector, context).catch(() => {
      throw outOfScope();
    });
    const manifest = connector.bundle.manifest;
    const choice = await selectConnectorKey(
      connector.id,
      context.org,
      manifest.baseUrl ?? "",
      !!manifest.requiresAuth,
    );
    if (choice.kind === "ready") accounts[connector.id] = choice.id;
    else if (choice.kind !== "anonymous")
      throw textError((t) =>
        t(
          "{name}: Connect the account to use in this organization.",
          "{name}: 이 조직에서 사용할 계정을 연결해 주세요.",
          { name: manifest.name },
        ),
      );
  }
  return accounts;
}

export async function startAddonScript(addon: Artifact, script: string, context: ArtifactContext) {
  const key = addonJobKey(addon.id, script, context);
  if (useJobs.getState()[key]?.state === "running") return;
  put(key, { state: "running" });
  const base = { id: addon.id, revision: addon.revision, context, entry: script };
  await accountsFor(addon, script, context)
    .then(async (accounts) => {
      const review = await invoke<{ ticket: string; runId: string }>("artifact_script", {
        request: { op: "review", ...base, accounts },
      });
      const result = await invoke<{
        completed: number;
        total: number;
        results: unknown[];
        error?: string;
      }>("artifact_script", {
        request: { op: "run", ...base, accounts, ticket: review.ticket, runId: review.runId },
      });
      put(key, {
        state: result.error ? "failed" : "done",
        completed: result.completed,
        total: result.total,
        results: result.results,
        error: result.error,
      });
    })
    .catch((e) => put(key, { state: "failed", error: e instanceof Error ? e.message : String(e) }));
}
