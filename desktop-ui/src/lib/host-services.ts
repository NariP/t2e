import { invoke } from "@tauri-apps/api/core";
import { displayLanguage } from "./error-text";
import { currentText } from "./translation.ts";

function currentPlaceLabel() {
  const t = currentText();
  return t("Current Mac location", "현재 Mac 위치");
}
export async function serviceCommand(command: string, args: Record<string, unknown>) {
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
