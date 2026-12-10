import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useState } from "react";
import forecastService from "../../../integrations/weather-forecast/artifact.json";
import locationService from "../../../integrations/weather-places/artifact.json";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import { Select } from "../../components/ui/select";
import { attempt } from "../../lib/attempt";
import type { Artifact, Manifest } from "../artifacts/author";
import { library } from "../artifacts/client";
import { reviewedAddon } from "../artifacts/reviewed";
import { useDirectory } from "../organizations/store";

type Fix = { latitude: number; longitude: number };
type Place = Fix & { id: number; name: string; country?: string; admin1?: string };
type Forecast = {
  current: {
    time: string;
    temperature_2m: number;
    apparent_temperature?: number;
    wind_speed_10m?: number;
    weather_code?: number;
  };
  current_units?: Record<string, string>;
  daily?: {
    time: string[];
    temperature_2m_min: number[];
    temperature_2m_max: number[];
    precipitation_probability_max: number[];
  };
};
const isPlaces = reviewedAddon(locationService, {});
const isForecast = reviewedAddon(forecastService, {});
function Weather({ org, ko }: { org: string; ko: boolean }) {
  const [list, setList] = useState<Artifact[]>([]);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Place[] | null>(null);
  const [weather, setWeather] = useState<Forecast | null>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const t = (en: string, kr: string) => (ko ? kr : en);
  const places = list.find(isPlaces);
  const forecast = list.find(isForecast);
  const refresh = useCallback(() => library.list({ organization: org }).then(setList), [org]);
  useEffect(() => {
    void refresh().catch((e) => setError(String(e)));
  }, [refresh]);
  async function act(fn: () => Promise<void>) {
    setBusy(true);
    setError("");
    await attempt(
      async () => {
        await fn();
      },
      async (e) => {
        setError(String(e));
      },
      async () => {
        setBusy(false);
      },
    );
  }
  const run = <T,>(item: Artifact, action: string, body: unknown) =>
    invoke<T>("run_artifact_action", {
      call: {
        id: item.id,
        revision: item.revision,
        action,
        body,
        context: { organization: org },
        requestId: crypto.randomUUID(),
        mode: "ask",
        confirmed: true,
        account: null,
      },
    });
  async function install() {
    for (const manifest of [locationService, forecastService]) {
      await library.install(
        {
          commit: null,
          origin: `local:open-meteo/${org}/${manifest.packageId}`,
          bundle: { manifest: manifest as Manifest, files: {} },
        },
        { organization: org },
      );
    }
    await refresh();
  }
  async function show(position: Fix, label: string) {
    if (!forecast) return;
    const answer = await run<Forecast>(forecast, "forecast", {
      latitude: position.latitude,
      longitude: position.longitude,
    });
    if (typeof answer.current?.temperature_2m !== "number")
      throw Error(t("The forecast is unavailable.", "기온을 조회할 수 없어요."));
    setName(label);
    setWeather(answer);
  }
  async function search() {
    if (!places) return;
    const response = await run<{ results?: Place[] }>(places, "places", {
      query,
      language: ko ? "ko" : "en",
    });
    setResults(response.results ?? []);
  }
  return (
    <section>
      {!places || !forecast ? (
        <Button disabled={busy} onClick={() => void act(install)}>
          {t("Connect weather services", "날씨 서비스 연결")}
        </Button>
      ) : (
        <>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void act(search);
            }}
          >
            <Label>
              {t("Place name", "지역 이름")}
              <Input
                value={query}
                onChange={(e) => setQuery(e.currentTarget.value)}
                maxLength={120}
              />
            </Label>
            <Button type="submit" disabled={busy || query.trim().length < 2}>
              {t("Search places", "지역 검색")}
            </Button>
          </form>
          <Button
            disabled={busy}
            onClick={() =>
              void act(async () => {
                const fix = await invoke<Fix>("weather_location");
                await show(fix, t("Current Mac location", "현재 Mac 위치"));
              })
            }
          >
            {t("Use current Mac location", "현재 Mac 위치 사용")}
          </Button>
          {results?.length === 0 && <p>{t("No matching places.", "검색한 지역이 없어요.")}</p>}
          <ul>
            {results?.map((place) => {
              const label = [place.name, place.admin1, place.country].filter(Boolean).join(", ");
              return (
                <li key={place.id}>
                  <Button disabled={busy} onClick={() => void act(() => show(place, label))}>
                    {label}
                  </Button>
                </li>
              );
            })}
          </ul>
          {weather && (
            <article>
              <h3>{name}</h3>
              <p>{weather.current.time}</p>
              <strong>
                {weather.current.temperature_2m}
                {weather.current_units?.temperature_2m ?? "°C"}
              </strong>
              {typeof weather.current.apparent_temperature === "number" && (
                <p>
                  {t("Feels like", "체감 기온")} · {weather.current.apparent_temperature}
                  {weather.current_units?.apparent_temperature ?? "°C"}
                </p>
              )}
              {typeof weather.current.wind_speed_10m === "number" && (
                <p>
                  {t("Wind speed", "풍속")} · {weather.current.wind_speed_10m}{" "}
                  {weather.current_units?.wind_speed_10m ?? "km/h"}
                </p>
              )}
              {weather.daily && (
                <ul>
                  {weather.daily.time.map((day, i) => (
                    <li key={day}>
                      {day} · {weather.daily?.temperature_2m_min[i]}–
                      {weather.daily?.temperature_2m_max[i]}°C ·{" "}
                      {weather.daily?.precipitation_probability_max[i]}%
                    </li>
                  ))}
                </ul>
              )}
            </article>
          )}
        </>
      )}
      {error && <p role="alert">{error}</p>}
      <small>Weather data by Open-Meteo · GeoNames</small>
    </section>
  );
}
export function WeatherPanel() {
  const { directory } = useDirectory();
  const [chosen, choose] = useState("");
  const org = directory?.organizations.find((o) => o.id === (chosen || directory.current))?.id;
  const ko = document.documentElement.lang === "ko";
  return (
    <>
      <Label>
        {ko ? "날씨 조직" : "Weather organization"}
        <Select value={org ?? ""} onChange={(e) => choose(e.currentTarget.value)}>
          <option value="">{ko ? "조직 선택" : "Select an organization"}</option>
          {directory?.organizations.map((o) => (
            <option key={o.id} value={o.id}>
              {o.name}
            </option>
          ))}
        </Select>
      </Label>
      {org && <Weather key={org} org={org} ko={ko} />}
    </>
  );
}
