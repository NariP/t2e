import { invoke } from "@tauri-apps/api/core";
import polish from "../../../integrations/gemini-polish/artifact.json";
import forecast from "../../../integrations/weather-forecast/artifact.json";
import places from "../../../integrations/weather-places/artifact.json";
import type { Manifest } from "../features/artifacts/author";
import { library } from "../features/artifacts/client";
import { type InstalledBundle, reviewedAddon } from "../features/artifacts/reviewed";
import { bindConnector } from "../features/organizations/connector-policy";
import { readDirectory, updateDirectory } from "../features/organizations/store";
import { displayLanguage } from "./error-text";
import { ORGS, PERSONAL, currentOrg } from "./orgs";

type Installed = InstalledBundle & { id: string; revision: string };
const services = {
  forecast: reviewedAddon(forecast, {}),
  places: reviewedAddon(places, {}),
  polish: reviewedAddon(polish, {}),
};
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
export async function serviceCommand(command: string, args: Record<string, unknown>) {
  const org = args.org ?? (currentOrg === "all" ? PERSONAL : currentOrg);
  if (!ORGS.some((row) => row.id === org)) throw Error("사용할 조직을 선택해 주세요.");
  const context = { organization: org };
  const action =
    command === "polish_text" ? "polish" : command === "weather_places" ? "places" : "forecast";
  const rows = await invoke<Installed[]>("artifact_library", { request: { op: "list", context } });
  const item =
    rows.find(services[action]) ??
    (action === "polish" ? await installPolish(String(org)) : undefined);
  if (action === "polish" && item) await bindPolish(item.id, String(org), args.accountId);
  if (!item)
    throw Error(
      action === "polish"
        ? "이 조직에 Gemini 글 다듬기 커넥터를 설치해 주세요."
        : "이 조직에 Open-Meteo 날씨 커넥터를 설치해 주세요.",
    );
  const run = <T>(body: unknown) =>
    invoke<T>("run_artifact_action", {
      call: {
        id: item.id,
        revision: item.revision,
        action,
        body,
        context,
        requestId: crypto.randomUUID(),
        mode: "ask",
        confirmed: true,
        account: args.accountId ?? null,
      },
    });
  if (action === "polish") {
    const r = await run<{ text: string; model: string; tokens: number | null }>({
      text: args.text,
      humanize: args.humanize === true,
    });
    return { text: r.text, model: r.model, usage: { totalTokenCount: r.tokens } };
  }
  if (action === "places")
    return run({
      query: args.query,
      language: displayLanguage(),
    });
  const fix =
    command === "weather_current"
      ? await invoke<{ latitude: number; longitude: number }>("weather_location", {
          allowPrompt: args.allowPrompt === true,
        })
      : { latitude: args.latitude, longitude: args.longitude };
  const result = await run(fix);
  return {
    forecast: result,
    checkedAt: new Date().toISOString(),
    location: command === "weather_current" ? { ...fix, label: "현재 Mac 위치" } : null,
  };
}
