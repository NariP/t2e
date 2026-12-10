import { invoke } from "@tauri-apps/api/core";
import polish from "../../../integrations/gemini-polish/artifact.json";
import forecast from "../../../integrations/weather-forecast/artifact.json";
import places from "../../../integrations/weather-places/artifact.json";
import { type InstalledBundle, reviewedAddon } from "../../../src/features/artifacts/reviewed";
import { ORGS, PERSONAL, currentOrg } from "./orgs";

type Installed = InstalledBundle & { id: string; revision: string };
const services = {
  forecast: reviewedAddon(forecast, {}),
  places: reviewedAddon(places, {}),
  polish: reviewedAddon(polish, {}),
};
export async function serviceCommand(command: string, args: Record<string, unknown>) {
  const org = args.org ?? (currentOrg === "all" ? PERSONAL : currentOrg);
  if (!ORGS.some((row) => row.id === org)) throw Error("사용할 조직을 선택해 주세요.");
  const context = { organization: org };
  const action =
    command === "polish_text" ? "polish" : command === "weather_places" ? "places" : "forecast";
  const rows = await invoke<Installed[]>("artifact_library", { request: { op: "list", context } });
  const item = rows.find(services[action]);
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
      language: document.documentElement.lang === "en" ? "en" : "ko",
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
