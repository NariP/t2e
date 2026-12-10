import { invoke } from "@tauri-apps/api/core";
import polish from "../../../integrations/gemini-polish/artifact.json";
import type { Manifest } from "../features/artifacts/author";
import { library } from "../features/artifacts/client";
import { type InstalledBundle, reviewedAddon } from "../features/artifacts/reviewed";
import { bindConnector } from "../features/organizations/connector-policy";
import { readDirectory, updateDirectory } from "../features/organizations/store";
import { displayLanguage } from "./error-text";
import { ORGS, PERSONAL, currentOrg } from "./orgs";

type Installed = InstalledBundle & { id: string; revision: string };
const isPolish = reviewedAddon(polish, {});
const installPolish = (org: string) =>
  library.install(
    {
      origin: `local:gemini-text/${org}`,
      commit: null,
      bundle: { manifest: polish as Manifest, files: {} },
    },
    { organization: org },
  );
async function bindPolish(connectorId: string, org: string, account: unknown) {
  const dir = await readDirectory();
  const service = dir.accounts.find((a) => a.id === account)?.service;
  if (
    !service ||
    dir.connectorBindings?.some(
      (b) => b.connectorId === connectorId && b.organization === org && b.service === service,
    )
  )
    return;
  await updateDirectory((s) =>
    bindConnector(s, { connectorId, organization: org, origin: polish.baseUrl }, service),
  );
}
async function weatherCommand(command: string, args: Record<string, unknown>) {
  if (command === "weather_places")
    return invoke("weather_places", { query: args.query, language: displayLanguage() });
  const fix =
    command === "weather_current"
      ? await invoke<{ latitude: number; longitude: number }>("weather_location", {
          allowPrompt: args.allowPrompt === true,
        })
      : { latitude: args.latitude as number, longitude: args.longitude as number };
  const forecast = await invoke("weather_forecast", fix);
  return {
    forecast,
    checkedAt: new Date().toISOString(),
    location: command === "weather_current" ? { ...fix, label: "현재 Mac 위치" } : null,
  };
}
export async function serviceCommand(command: string, args: Record<string, unknown>) {
  if (command.startsWith("weather_")) return weatherCommand(command, args);
  const org = args.org ?? (currentOrg === "all" ? PERSONAL : currentOrg);
  if (!ORGS.some((row) => row.id === org)) throw Error("사용할 조직을 선택해 주세요.");
  const context = { organization: org };
  const rows = await invoke<Installed[]>("artifact_library", { request: { op: "list", context } });
  const item = rows.find(isPolish) ?? (await installPolish(String(org)));
  if (item) await bindPolish(item.id, String(org), args.accountId);
  if (!item) throw Error("이 조직에 Gemini 글 다듬기 커넥터를 설치해 주세요.");
  const r = await invoke<{ text: string; model: string; tokens: number | null }>(
    "run_artifact_action",
    {
      call: {
        id: item.id,
        revision: item.revision,
        action: "polish",
        body: { text: args.text, humanize: args.humanize === true },
        context,
        requestId: crypto.randomUUID(),
        mode: "ask",
        confirmed: true,
        account: args.accountId ?? null,
      },
    },
  );
  return { text: r.text, model: r.model, usage: { totalTokenCount: r.tokens } };
}
