import { ErrorLine } from "@/components/ui/error-line";
import { useDisplayLanguage, useText } from "@/features/organizations/language";
import { attempt } from "@/lib/attempt";
import { errorMessage } from "@/lib/error-text";
import { formatTime } from "@/lib/format";
import { call, nativeWorkspace, remoteWorkspace } from "@/lib/workspace";
import { useEffect, useState } from "react";
import { z } from "zod";
import { services } from "../../../src-tauri/declarations/services/index";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
const placeReply = z.object({
  id: z.number(),
  name: z.string(),
  country: z.string().nullish(),
  admin: z.string().nullish(),
  latitude: z.number(),
  longitude: z.number(),
});
const placesReply = z.object({ places: z.array(placeReply).nullish() });
const weatherReply = z.object({
  forecast: z.object({
    current: z.object({
      temperature: z.number().nullable(),
      apparentTemperature: z.number().nullable(),
      windSpeed: z.number().nullable(),
      conditionCode: z.number().nullable(),
    }),
    daily: z.array(
      z.object({
        date: z.string(),
        maxTemperature: z.number().nullable(),
        minTemperature: z.number().nullable(),
        precipitationProbability: z.number().nullable(),
      }),
    ),
  }),
  checkedAt: z.string(),
  location: z.object({ label: z.string() }).nullish(),
});

type Place = z.infer<typeof placeReply>;
type Weather = z.infer<typeof weatherReply>;

const weatherSource = services.find((service) => service.does.weather);
type Source = Pick<(typeof services)[number], "attribution" | "privacyNote">;

export function WeatherPanel({ source = weatherSource }: { source?: Source }) {
  const language = useDisplayLanguage();
  const t = useText();
  const hostLocationAvailable = nativeWorkspace && !remoteWorkspace;
  const [query, setQuery] = useState("");
  const [places, setPlaces] = useState<Place[]>([]);
  const [place, setPlace] = useState<Place | null>(null);
  const [data, setData] = useState<Weather | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(hostLocationAvailable);
  useEffect(() => {
    if (!hostLocationAvailable) return;
    let active = true;
    void call("weather_current", { allowPrompt: false })
      .then((response) => {
        if (active) {
          setData(weatherReply.parse(response));
          setPlace(null);
          setError("");
        }
      })
      .catch((e) => {
        if (active)
          setError(
            errorMessage(e, { en: "Could not load the weather.", ko: "날씨를 불러오지 못했어요." }),
          );
      })
      .finally(() => {
        if (active) setBusy(false);
      });
    return () => {
      active = false;
    };
  }, [hostLocationAvailable]);
  async function current() {
    setBusy(true);
    setError("");
    setData(null);
    setPlace(null);
    setPlaces([]);
    await attempt(
      async () => {
        setData(weatherReply.parse(await call("weather_current", { allowPrompt: true })));
      },
      (e) => {
        setError(
          errorMessage(
            e,
            t("Could not change the weather location.", "날씨 위치를 바꾸지 못했어요."),
          ),
        );
      },
      () => {
        setBusy(false);
      },
    );
  }
  async function search() {
    setBusy(true);
    setError("");
    await attempt(
      async () => {
        const value = placesReply.parse(await call("weather_places", { query }));
        setPlaces(value.places || []);
        if (!value.places?.length)
          setError(
            t(
              "No matching place. Try the English name too.",
              "일치하는 지역이 없어요. 영문 이름도 시도해 보세요.",
            ),
          );
      },
      (e) => {
        setError(
          errorMessage(
            e,
            t("Could not change the weather location.", "날씨 위치를 바꾸지 못했어요."),
          ),
        );
      },
      () => {
        setBusy(false);
      },
    );
  }
  async function choose(p: Place) {
    setBusy(true);
    setError("");
    setData(null);
    await attempt(
      async () => {
        const value = await call("weather_forecast", {
          latitude: p.latitude,
          longitude: p.longitude,
        });
        setData(weatherReply.parse(value));
        setPlace(p);
        setPlaces([]);
      },
      (e) => {
        setError(
          errorMessage(
            e,
            t("Could not change the weather location.", "날씨 위치를 바꾸지 못했어요."),
          ),
        );
      },
      () => {
        setBusy(false);
      },
    );
  }
  return (
    <div className="tool-pane">
      <h2>{t("Weather", "날씨")}</h2>
      <Button
        variant="outline"
        disabled={busy || !hostLocationAvailable}
        onClick={() => void current()}
      >
        {busy
          ? t("Checking the weather…", "날씨 확인 중…")
          : t("Use current Mac location", "현재 Mac 위치 사용")}
      </Button>
      <p>{source?.privacyNote[language]}</p>
      {remoteWorkspace && (
        <p>
          {t(
            "Allow location the first time in T2E on the Mac. After that you can ask for the current Mac weather in the Today chat.",
            "첫 위치 허용은 Mac 티투이에서 해주세요. 이후 오늘 대화에서 현재 Mac 날씨를 요청할 수 있어요.",
          )}
        </p>
      )}
      <form
        className="tool-controls"
        onSubmit={(e) => {
          e.preventDefault();
          void search();
        }}
      >
        <Input
          aria-label={t("Weather place", "날씨 지역")}
          placeholder={t("Find another place · e.g. Seoul", "다른 지역 찾기 · 예: Seoul")}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <Button disabled={busy || !nativeWorkspace || query.length < 2}>
          {t("Find place", "지역 찾기")}
        </Button>
      </form>
      <ErrorLine>{error}</ErrorLine>
      {places.map((p) => (
        <Button variant="outline" key={p.id} onClick={() => void choose(p)}>
          {p.name} · {p.admin} · {p.country}
        </Button>
      ))}
      {data && (
        <>
          <h3>{data.location?.label || place?.name}</h3>
          <strong className="weather-temperature">{data.forecast.current.temperature}°</strong>
          <p>
            {t("Feels like {apparent}° · Wind {wind} km/h", "체감 {apparent}° · 바람 {wind} km/h", {
              apparent: data.forecast.current.apparentTemperature ?? "",
              wind: data.forecast.current.windSpeed ?? "",
            })}
          </p>
          {data.forecast.daily.map((day) => (
            <div className="tool-card" key={day.date}>
              {day.date}
              <p>
                {t("{min}° ~ {max}° · Rain {rain}%", "{min}° ~ {max}° · 강수 {rain}%", {
                  min: day.minTemperature ?? "",
                  max: day.maxTemperature ?? "",
                  rain: day.precipitationProbability ?? "",
                })}
              </p>
            </div>
          ))}
          <small>{t("Checked {time}", "조회 {time}", { time: formatTime(data.checkedAt) })}</small>
        </>
      )}
      {source && (
        <a href={source.attribution.url} target="_blank" rel="noreferrer">
          {source.attribution.label[language]}
        </a>
      )}
    </div>
  );
}
