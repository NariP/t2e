import { invoke } from "@tauri-apps/api/core";
import { library } from "../features/artifacts/client";
import { bindConnector } from "../features/organizations/connector-policy";
import { readDirectory, updateDirectory } from "../features/organizations/store";
import { displayLanguage } from "./error-text";
import { ORGS, PERSONAL, currentOrg } from "./orgs";
import { currentText, textError } from "./translation.ts";

async function bindPolish(connectorId: string, org: string, origin: string, account: unknown) {
  const dir = await readDirectory();
  const service = dir.accounts.find((a) => a.id === account)?.service;
  if (
    !service ||
    dir.connectorBindings?.some(
      (b) => b.connectorId === connectorId && b.org === org && b.service === service,
    )
  )
    return;
  if (new URL(origin).origin !== "https://generativelanguage.googleapis.com")
    throw Error("커넥터 자격 설정에서 이 주소에 사용할 계정을 먼저 연결해 주세요.");
  await updateDirectory((s) => bindConnector(s, { connectorId, org, origin }, service));
}
function currentPlaceLabel() {
  const t = currentText();
  return t("Current Mac location", "현재 Mac 위치");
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
    location: command === "weather_current" ? { ...fix, label: currentPlaceLabel() } : null,
  };
}
export async function serviceCommand(command: string, args: Record<string, unknown>) {
  if (command.startsWith("weather_")) return weatherCommand(command, args);
  const org = args.org ?? (currentOrg === "all" ? PERSONAL : currentOrg);
  if (typeof org !== "string" || !ORGS.some((row) => row.id === org))
    throw textError((t) => t("Choose the organization to use.", "사용할 조직을 선택해 주세요."));
  const context = { org };
  const connectors = (await library.list(context)).filter(
    (item) => item.origin && item.bundle.manifest.kind === "connector",
  );
  const item =
    connectors.find(({ bundle }) => bundle.manifest.provider === "geminiText") ??
    connectors.find(({ bundle }) =>
      bundle.manifest.actions?.some((action) => action.id === "polish"),
    );
  const origin = item?.bundle.manifest.baseUrl;
  if (!item || !origin)
    throw Error("이 조직에 Gemini 글 다듬기 커넥터를 추천 목록에서 설치해 주세요.");
  await bindPolish(item.id, org, origin, args.accountId);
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
