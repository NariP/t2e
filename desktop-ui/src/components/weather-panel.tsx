import { ErrorLine } from "@/components/ui/error-line";
import { attempt } from "@/lib/attempt";
import { errorMessage } from "@/lib/error-text";
import { formatTime } from "@/lib/format";
import { call, nativeWorkspace, remoteWorkspace } from "@/lib/workspace";
import { useEffect, useState } from "react";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
type Place = {
  id: number;
  name: string;
  country: string;
  admin1?: string;
  latitude: number;
  longitude: number;
};
type Weather = {
  forecast: {
    current: {
      temperature_2m: number;
      apparent_temperature: number;
      wind_speed_10m: number;
      weather_code: number;
    };
    daily: {
      time: string[];
      temperature_2m_max: number[];
      temperature_2m_min: number[];
      precipitation_probability_max: number[];
    };
  };
  checkedAt: string;
  location?: { label: string; observedAt: string };
};
export function WeatherPanel() {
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
    void call<Weather>("weather_current", { allowPrompt: false })
      .then((value) => {
        if (active) {
          setData(value);
          setPlace(null);
          setError("");
        }
      })
      .catch((e) => {
        if (active) setError(errorMessage(e, "날씨를 불러오지 못했어요."));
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
        setData(await call<Weather>("weather_current", { allowPrompt: true }));
      },
      (e) => {
        setError(errorMessage(e, "날씨 위치를 바꾸지 못했어요."));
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
        const value = await call<{ results?: Place[] }>("weather_places", { query });
        setPlaces(value.results || []);
        if (!value.results?.length) setError("일치하는 지역이 없어요. 영문 이름도 시도해 보세요.");
      },
      (e) => {
        setError(errorMessage(e, "날씨 위치를 바꾸지 못했어요."));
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
        const value = await call<Weather>("weather_forecast", {
          latitude: p.latitude,
          longitude: p.longitude,
        });
        setData(value);
        setPlace(p);
        setPlaces([]);
      },
      (e) => {
        setError(errorMessage(e, "날씨 위치를 바꾸지 못했어요."));
      },
      () => {
        setBusy(false);
      },
    );
  }
  return (
    <div className="tool-pane">
      <h2>날씨</h2>
      <Button
        variant="outline"
        disabled={busy || !hostLocationAvailable}
        onClick={() => void current()}
      >
        {busy ? "날씨 확인 중…" : "현재 Mac 위치 사용"}
      </Button>
      <p>
        한 번 허용하면 오전 브리핑에서도 현재 Mac 위치로 조회해요. 위치 이력은 저장하지 않으며, 약
        1km 단위의 좌표로 Open-Meteo 날씨를 확인해요.
      </p>
      {remoteWorkspace && (
        <p>
          첫 위치 허용은 Mac 티투이에서 해주세요. 이후 오늘 대화에서 현재 Mac 날씨를 요청할 수
          있어요.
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
          aria-label="날씨 지역"
          placeholder="다른 지역 찾기 · 예: Seoul"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <Button disabled={busy || !nativeWorkspace || query.length < 2}>지역 찾기</Button>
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
            체감 {data.forecast.current.apparent_temperature}° · 바람{" "}
            {data.forecast.current.wind_speed_10m} km/h
          </p>
          {data.forecast.daily.time.map((time, i) => (
            <div className="tool-card" key={time}>
              {time}
              <p>
                {data.forecast.daily.temperature_2m_min[i]}° ~{" "}
                {data.forecast.daily.temperature_2m_max[i]}° · 강수{" "}
                {data.forecast.daily.precipitation_probability_max[i]}%
              </p>
            </div>
          ))}
          <small>조회 {formatTime(data.checkedAt)}</small>
        </>
      )}
      <a href="https://open-meteo.com/" target="_blank" rel="noreferrer">
        Weather data by Open-Meteo
      </a>
    </div>
  );
}
