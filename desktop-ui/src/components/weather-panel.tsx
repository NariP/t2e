import { ErrorLine } from "@/components/ui/error-line";
import { useText } from "@/features/organizations/language";
import { attempt } from "@/lib/attempt";
import { errorMessage } from "@/lib/error-text";
import { formatTime } from "@/lib/format";
import { call, nativeWorkspace, remoteWorkspace } from "@/lib/workspace";
import { useEffect, useState } from "react";
import { z } from "zod";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
const placeReply = z.object({
  id: z.number(),
  name: z.string(),
  country: z.string().nullish(),
  admin1: z.string().nullish(),
  latitude: z.number(),
  longitude: z.number(),
});
const placesReply = z.object({ results: z.array(placeReply).nullish() });
const weatherReply = z.object({
  forecast: z.object({
    current: z.object({
      temperature_2m: z.number().nullable(),
      apparent_temperature: z.number().nullable(),
      wind_speed_10m: z.number().nullable(),
      weather_code: z.number().nullable(),
    }),
    daily: z.object({
      time: z.array(z.string()),
      temperature_2m_max: z.array(z.number().nullable()),
      temperature_2m_min: z.array(z.number().nullable()),
      precipitation_probability_max: z.array(z.number().nullable()),
    }),
  }),
  checkedAt: z.string(),
  location: z.object({ label: z.string() }).nullish(),
});

type Place = z.infer<typeof placeReply>;
type Weather = z.infer<typeof weatherReply>;

const weatherSource = "Open-Meteo";
export function WeatherPanel() {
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
        setPlaces(value.results || []);
        if (!value.results?.length)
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
      <p>
        {t(
          "Once you allow access, the morning briefing also uses this Mac's current location. Location history isn't saved. {source} receives coordinates rounded to about 1 km.",
          "한 번 허용하면 오전 브리핑에서도 현재 Mac 위치로 조회해요. 위치 이력은 저장하지 않으며, 약 1km 단위의 좌표로 {source} 날씨를 확인해요.",
          { source: weatherSource },
        )}
      </p>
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
          {p.name} · {p.admin1} · {p.country}
        </Button>
      ))}
      {data && (
        <>
          <h3>{data.location?.label || place?.name}</h3>
          <strong className="weather-temperature">{data.forecast.current.temperature_2m}°</strong>
          <p>
            {t("Feels like {apparent}° · Wind {wind} km/h", "체감 {apparent}° · 바람 {wind} km/h", {
              apparent: data.forecast.current.apparent_temperature ?? "",
              wind: data.forecast.current.wind_speed_10m ?? "",
            })}
          </p>
          {data.forecast.daily.time.map((time, i) => (
            <div className="tool-card" key={time}>
              {time}
              <p>
                {t("{min}° ~ {max}° · Rain {rain}%", "{min}° ~ {max}° · 강수 {rain}%", {
                  min: data.forecast.daily.temperature_2m_min[i] ?? "",
                  max: data.forecast.daily.temperature_2m_max[i] ?? "",
                  rain: data.forecast.daily.precipitation_probability_max[i] ?? "",
                })}
              </p>
            </div>
          ))}
          <small>{t("Checked {time}", "조회 {time}", { time: formatTime(data.checkedAt) })}</small>
        </>
      )}
      <a href="https://open-meteo.com/" target="_blank" rel="noreferrer">
        Weather data by {weatherSource}
      </a>
    </div>
  );
}
