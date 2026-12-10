import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import { Button } from "../../components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "../../components/ui/card";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import { Select } from "../../components/ui/select";
import { attempt } from "../../lib/attempt";
import { ArchivedSessions } from "./ArchivedSessions";
import { type MaintenanceRequest, type TimeWindow, formatBytes } from "./chat";
export { parseMaintenanceRequest } from "./chat";
type Language = "en" | "ko";
type Item = { id: string; bytes: number; busy: boolean };
type Report = { items: Item[]; totals: Record<string, number>; reclaimable: number };
type Review = { items: Item[]; ticket: number };
type Mode = "off" | "mac" | "display";
type Settings = { duringWork: boolean; window: TimeWindow | null };
type Power = {
  settings: Settings;
  manual: Mode;
  active: Mode;
  localJobs: number;
  error: string | null;
};
type System = {
  memoryBytes: number | null;
  memoryUsed: number | null;
  diskAvailable: number | null;
  diskTotal: number | null;
  batteryPercent: number | null;
};
function Copy(language: Language) {
  return (en: string, ko: string) => (language === "ko" ? ko : en);
}
const names: Record<string, [string, string]> = {
  cache: ["Cache", "캐시"],
  temp: ["Temporary files", "작업 임시 파일"],
  media: ["Completed media", "완성 영상·이미지"],
  sessions: ["Sessions", "세션 기록"],
  attachments: ["Attachments", "첨부"],
};
function Storage({ language }: { language: Language }) {
  const t = Copy(language);
  const [report, setReport] = useState<Report | null>(null);
  const [review, setReview] = useState<Review | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    invoke<Report>("storage_report")
      .then((r) => {
        if (live) setReport(r);
      })
      .catch((e) => {
        if (live) setError(String(e));
      });
    return () => {
      live = false;
    };
  }, []);
  function toggle(id: string) {
    setReview(null);
    setSelected((s) => (s.includes(id) ? s.filter((v) => v !== id) : [...s, id]));
  }
  async function act() {
    setBusy(true);
    setError("");
    await attempt(
      async () => {
        if (review) {
          await invoke("storage_clean", { ticket: review.ticket });
          setReview(null);
          setSelected([]);
          setReport(await invoke<Report>("storage_report"));
        } else {
          setReview(await invoke<Review>("storage_preview", { selected }));
        }
      },
      async (e) => {
        setReview(null);
        setError(String(e));
      },
      async () => {
        setBusy(false);
      },
    );
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("Storage", "저장 공간")}</CardTitle>
      </CardHeader>
      <CardContent>
        {report && (
          <>
            <p>
              {t("Available to clean", "지금 정리할 수 있는 용량")} ·{" "}
              {formatBytes(report.reclaimable)}
            </p>
            {Object.entries(names).map(([group, name]) => (
              <details key={group}>
                <summary>
                  {t(...name)} · {formatBytes(report.totals[group] ?? 0)}
                </summary>
                {report.items
                  .filter((item) => item.id.startsWith(`${group}/`))
                  .map((item) => (
                    <Label key={item.id}>
                      <Input
                        type="checkbox"
                        disabled={busy || item.busy || group === "attachments"}
                        checked={selected.includes(item.id)}
                        onChange={() => toggle(item.id)}
                      />
                      {item.id.slice(group.length + 1)} · {formatBytes(item.bytes)}{" "}
                      {item.busy ? t("(in use)", "(사용 중)") : null}
                    </Label>
                  ))}
              </details>
            ))}
            {review && (
              <section aria-label={t("Cleanup preview", "정리 미리보기")}>
                <h3>{t("Files to remove", "삭제할 파일")}</h3>
                <ul>
                  {review.items.map((i) => (
                    <li key={i.id}>
                      {i.id} · {formatBytes(i.bytes)}
                    </li>
                  ))}
                </ul>
                <Button disabled={busy} variant="outline" onClick={() => setReview(null)}>
                  {t("Cancel", "취소")}
                </Button>
              </section>
            )}
            <Button
              variant={review ? "destructive" : "outline"}
              onClick={() => void act()}
              disabled={!selected.length || busy}
            >
              {review
                ? t("Confirm cleanup", "선택한 파일 정리")
                : t("Review cleanup", "정리 내용 확인")}
            </Button>
          </>
        )}
        {error && <p role="alert">{error}</p>}
      </CardContent>
    </Card>
  );
}
function clock(minute: number) {
  return `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
}
function minutes(text: string) {
  const [hours, mins] = text.split(":").map(Number);
  return hours * 60 + mins;
}
export function Sleep({
  language,
  request,
}: { language: Language; request?: MaintenanceRequest | null }) {
  const t = Copy(language);
  const [value, setValue] = useState<Power | null>(null);
  const [draft, setDraft] = useState<Settings | null>(null);
  const [hour, setHour] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const start = request?.kind === "sleep" ? request.window?.start : undefined;
  const end = request?.kind === "sleep" ? request.window?.end : undefined;
  useEffect(() => {
    let live = true;
    (async () => {
      let result = await invoke<Power>("sleep_settings");
      if (live && start !== undefined && end !== undefined) {
        result = await invoke<Power>("sleep_save", {
          settings: { ...result.settings, window: { start, end } },
        });
      }
      if (live) {
        setValue(result);
        setDraft(result.settings);
      }
    })().catch((e) => {
      if (live) setError(String(e));
    });
    return () => {
      live = false;
    };
  }, [start, end]);
  async function change(command: string, args: Record<string, unknown>) {
    setBusy(true);
    setError("");
    await attempt(
      async () => {
        const next = await invoke<Power>(command, args);
        setValue(next);
        setDraft(next.settings);
      },
      async (e) => {
        setError(String(e));
      },
      async () => {
        setBusy(false);
      },
    );
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("Keep Mac awake", "잠자기 방지")}</CardTitle>
      </CardHeader>
      <CardContent>
        {draft && value && (
          <>
            <Label>
              <Input
                type="checkbox"
                checked={draft.duringWork}
                onChange={(e) => setDraft({ ...draft, duringWork: e.currentTarget.checked })}
              />
              {t("While local jobs run", "이 Mac에서 작업하는 동안")}
            </Label>
            <Label>
              <Input
                type="checkbox"
                checked={Boolean(draft.window)}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    window: e.currentTarget.checked ? { start: 1380, end: 420 } : null,
                  })
                }
              />
              {t("During a daily schedule", "매일 지정한 시간대 동안")}
            </Label>
            {draft.window && (
              <div>
                {(["start", "end"] as const).map((key) => (
                  <Label key={key}>
                    {key === "start" ? t("From", "시작") : t("Until", "종료")}
                    <Input
                      type="time"
                      value={clock(draft.window?.[key] ?? 0)}
                      onChange={(e) => {
                        const n = minutes(e.currentTarget.value);
                        if (draft.window && Number.isFinite(n))
                          setDraft({ ...draft, window: { ...draft.window, [key]: n } });
                      }}
                    />
                  </Label>
                ))}
              </div>
            )}
            <Button disabled={busy} onClick={() => void change("sleep_save", { settings: draft })}>
              {t("Save schedule", "일정 저장")}
            </Button>
            <Label>
              {t("Manual mode", "수동 모드")}
              <Select
                value={value.manual}
                disabled={busy}
                onChange={(e) => void change("sleep_manual", { mode: e.currentTarget.value, hour })}
              >
                <option value="off">{t("Follow schedule", "자동")}</option>
                <option value="mac">{t("Mac only", "Mac만 깨우기")}</option>
                <option value="display">{t("Mac and display", "화면도 켜두기")}</option>
              </Select>
            </Label>
            <Label>
              <Input
                type="checkbox"
                checked={hour}
                onChange={(e) => setHour(e.currentTarget.checked)}
              />
              {t("Limit manual mode to one hour", "수동 모드는 한 시간 동안")}
            </Label>
            <p>
              {t("Running local jobs", "실행 중인 로컬 작업")} · {value.localJobs}
            </p>
            {value.error && <p role="alert">{value.error}</p>}
          </>
        )}
        {error && <p role="alert">{error}</p>}
      </CardContent>
    </Card>
  );
}
function Machine({ language }: { language: Language }) {
  const t = Copy(language);
  const [info, setInfo] = useState<System | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    invoke<System>("system_status")
      .then((v) => {
        if (live) setInfo(v);
      })
      .catch((e) => {
        if (live) setError(String(e));
      });
    return () => {
      live = false;
    };
  }, []);
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("This Mac", "이 Mac")}</CardTitle>
      </CardHeader>
      <CardContent>
        {info && (
          <dl>
            <dt>{t("Memory in use / installed", "사용 중인 메모리 / 전체")}</dt>
            <dd>
              {info.memoryUsed == null ? "—" : formatBytes(info.memoryUsed)} /{" "}
              {info.memoryBytes === null ? "—" : formatBytes(info.memoryBytes)}
            </dd>
            <dt>{t("Available disk space", "디스크 여유 공간")}</dt>
            <dd>
              {info.diskAvailable === null ? "—" : formatBytes(info.diskAvailable)} /{" "}
              {info.diskTotal === null ? "—" : formatBytes(info.diskTotal)}
            </dd>
            <dt>{t("Battery", "배터리")}</dt>
            <dd>{info.batteryPercent === null ? "—" : `${info.batteryPercent}%`}</dd>
          </dl>
        )}
        {error && <p role="alert">{error}</p>}
      </CardContent>
    </Card>
  );
}
export default function StoragePanel({
  language = "en",
  request,
}: { language?: Language; request?: MaintenanceRequest | null }) {
  return (
    <div className="settings-stack">
      {request?.kind === "sleep" && <Sleep language={language} request={request} />}
      <Storage language={language} />
      <ArchivedSessions language={language} />
      {request?.kind !== "sleep" && <Sleep language={language} />}
      <Machine language={language} />
    </div>
  );
}
export function StorageNotice({
  language = "en",
  onOpen,
}: { language?: Language; onOpen: () => void }) {
  const [bytes, setBytes] = useState<number | null>(null);
  const promise = useRef<Promise<number | null> | null>(null);
  const t = Copy(language);
  useEffect(() => {
    let live = true;
    if (!promise.current) promise.current = invoke<number | null>("storage_notice");
    promise.current
      .then((n) => {
        if (live) setBytes(n);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);
  if (bytes === null) return null;
  return (
    <aside>
      <p>
        {language === "ko"
          ? `지금 ${formatBytes(bytes)} 정리할 수 있어요`
          : `You can clean up ${formatBytes(bytes)} now`}
      </p>
      <Button onClick={onOpen}>{t("Review storage", "저장 공간 보기")}</Button>
      <Button variant="ghost" onClick={() => setBytes(null)}>
        {t("Dismiss", "닫기")}
      </Button>
    </aside>
  );
}
export function ReleaseButton({ language = "en" }: { language?: Language }) {
  const [version, setVersion] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef(false);
  useEffect(() => {
    let live = true;
    invoke<string | null>("release_status")
      .then((v) => {
        if (live) setVersion(v);
      })
      .catch((e) => {
        if (live) setError(String(e));
      });
    return () => {
      live = false;
    };
  }, []);
  async function start() {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError("");
    await attempt(
      async () => {
        await invoke("release_install", { version });
        setVersion(null);
      },
      async (e) => {
        setError(String(e));
      },
      async () => {
        pending.current = false;
        setBusy(false);
      },
    );
  }
  return (
    <>
      {version && (
        <Button disabled={busy} onClick={() => void start()}>
          {language === "ko" ? `v${version}으로 업데이트` : `Update to v${version}`}
        </Button>
      )}
      {error && <p role="alert">{error}</p>}
    </>
  );
}

export { StoragePanel };
