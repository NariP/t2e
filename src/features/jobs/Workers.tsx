import { invoke } from "@tauri-apps/api/core";
import { type FormEvent, useEffect, useState } from "react";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import { Select } from "../../components/ui/select";
import { attempt } from "../../lib/attempt";
import {
  type Location,
  type Operation,
  afterSubmit,
  locationOptions,
  requestToken,
} from "./worker-policy";
type ResultRow = { source: string; id: string; at: number; ok: boolean; value: string };
type State = {
  results: ResultRow[];
  jobs: { id: string; due: number; interval: number }[];
  subscriptions: string[];
  addons?: { id: string; enabled: boolean; revision: number; topic: string }[];
};
const request = <T,>(data: Record<string, unknown>) =>
  invoke<T>("jobs_control", { action: { kind: "worker", request: data } });

export default function Workers({
  organization,
  language,
}: { organization: string; language: "en" | "ko" }) {
  const t = (en: string, ko: string) => (language === "ko" ? ko : en);
  const [locations, saveLocations] = useState<Location[]>([]);
  const [target, choose] = useState("mac");
  const [view, setView] = useState("mac");
  const [operation, op] = useState<Operation>("record");
  const [mode, change] = useState("once");
  const [value, edit] = useState("");
  const [interval, setInterval] = useState("60");
  const [when, setWhen] = useState("");
  const [name, setName] = useState("");
  const [alias, setAlias] = useState("");
  const [error, report] = useState("");
  const [status, show] = useState("");
  const [busy, block] = useState(false);
  const [result, results] = useState<State | null>(null);
  useEffect(() => {
    let active = true;
    request<Location[]>({ kind: "locations", organization })
      .then((rows) => {
        if (active) saveLocations(rows);
      })
      .catch((e) => {
        if (active) report(String(e));
      });
    return () => {
      active = false;
    };
  }, [organization]);
  async function refreshHosts() {
    saveLocations(await request<Location[]>({ kind: "locations", organization }));
  }
  async function act(work: () => Promise<void>) {
    if (busy) return;
    block(true);
    report("");
    show("");
    await attempt(
      async () => {
        await work();
      },
      async (e) => {
        report(String(e));
      },
      async () => {
        block(false);
      },
    );
  }
  const possible = locationOptions(locations, mode === "addon" ? "record" : operation);
  const selected = possible.some((o) => o.id === target) ? target : (possible[0]?.id ?? "");
  const rpc = (location: string, input: Record<string, unknown>) =>
    request({ kind: "run", location, organization, input: { ...input, organization } });
  async function inspect(location: string) {
    setView(location);
    results((await rpc(location, { kind: "state" })) as State);
    await refreshHosts();
  }
  async function submit(e: FormEvent) {
    e.preventDefault();
    await act(async () => {
      let data: Record<string, unknown>;
      let opDef: Record<string, unknown> = { kind: operation };
      if (operation === "record") opDef = { kind: operation, text: value };
      if (operation === "browserSite") opDef = { kind: operation, profile: value };
      if (mode === "addon") data = { kind: "enable" };
      else {
        const schedule =
          mode === "routine"
            ? {
                kind: "routine",
                at: Math.floor(Date.parse(when) / 1000),
                everySeconds: Number(interval) * 60,
              }
            : { kind: "once" };
        data = { kind: "submit", operation: opDef, when: schedule };
      }
      const token = await requestToken(localStorage, [organization, selected, data]);
      const id = token.id;
      await rpc(selected, { ...data, id });
      token.accepted();
      choose(afterSubmit(selected, mode));
      show(
        t("Accepted on ", "접수 위치 ") +
          (locations.find((row) => row.id === selected)?.name ?? selected),
      );
      await inspect(selected);
    });
  }
  return (
    <section id="worker-locations">
      <h2>{t("Execution locations", "실행 위치")}</h2>
      {error && <p role="alert">{error}</p>}
      {status && <output>{status}</output>}
      <details>
        <summary>{t("Connect a Linux worker", "Linux 워커 연결")}</summary>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void act(async () => {
              await request({ kind: "connect", organization, name, alias });
              await refreshHosts();
              setAlias("");
              setName("");
            });
          }}
        >
          <Label>
            {t("Server name", "서버 이름")}
            <Input required value={name} onChange={(e) => setName(e.target.value)} maxLength={80} />
          </Label>
          <Label>
            {t("SSH host alias", "SSH 호스트 별칭")}
            <Input
              required
              value={alias}
              onChange={(e) => setAlias(e.target.value)}
              maxLength={128}
            />
          </Label>
          <Button disabled={busy} type="submit">
            {t("Connect worker", "워커 연결")}
          </Button>
        </form>
      </details>
      <form onSubmit={submit}>
        <Label>
          {t("Run type", "실행 종류")}
          <Select value={mode} onChange={(e) => change(e.target.value)}>
            <option value="once">{t("One-time job", "일회성 작업")}</option>
            <option value="routine">{t("Scheduled routine", "예약 루틴")}</option>
            <option value="addon">{t("Enable journal events", "일지 이벤트 구독 켜기")}</option>
          </Select>
        </Label>
        {mode !== "addon" && (
          <>
            <Label>
              {t("Operation", "동작")}
              <Select value={operation} onChange={(e) => op(e.target.value as Operation)}>
                <option value="record">{t("Save a journal record", "작업 기록 남기기")}</option>
                <option value="browserSite">
                  {t("Read shared browser site", "공유된 브라우저 사이트 읽기")}
                </option>
                <option value="githubAccount">
                  {t("Read GitHub account name", "GitHub 계정 이름 조회")}
                </option>
              </Select>
            </Label>
            {operation !== "githubAccount" && (
              <Label>
                {operation === "record"
                  ? t("Record", "기록")
                  : t("Paired Chrome profile ID", "연결된 Chrome 프로필 ID")}
                <Input
                  value={value}
                  onChange={(e) => edit(e.target.value)}
                  required
                  maxLength={operation === "record" ? 16384 : 128}
                />
              </Label>
            )}
            {mode === "routine" && (
              <>
                <Label>
                  {t("Start time", "시작 시각")}
                  <Input
                    type="datetime-local"
                    required
                    value={when}
                    onChange={(e) => setWhen(e.target.value)}
                  />
                </Label>
                <Label>
                  {t("Repeat every (minutes)", "반복 간격(분)")}
                  <Input
                    type="number"
                    min={1}
                    max={525600}
                    required
                    value={interval}
                    onChange={(e) => setInterval(e.target.value)}
                  />
                </Label>
              </>
            )}
          </>
        )}
        <Label>
          {t("Run on", "실행할 위치")}
          <Select required value={selected} onChange={(e) => choose(e.target.value)}>
            {possible.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
          </Select>
        </Label>
        {!possible.length && operation === "githubAccount" && (
          <p>
            {t(
              "Connect GitHub on the server, then refresh its results.",
              "서버에서 GitHub 계정을 연결한 후 해당 서버 결과를 새로고침하세요.",
            )}
          </p>
        )}
        <Button type="submit" disabled={busy || !selected}>
          {t("Apply", "적용")}
        </Button>
      </form>
      <h3>{t("Worker results", "워커 결과")}</h3>
      <Label>
        {t("Inspect location", "결과를 볼 위치")}
        <Select
          value={view}
          onChange={(e) => {
            setView(e.target.value);
            results(null);
          }}
        >
          {locations.map((l) => (
            <option key={l.id} value={l.id}>
              {l.name}
            </option>
          ))}
        </Select>
      </Label>
      <Button variant="ghost" disabled={busy} onClick={() => act(() => inspect(view))}>
        {t("Refresh results", "결과 새로고침")}
      </Button>
      {view !== "mac" && (
        <Button
          disabled={busy}
          variant="ghost"
          onClick={() =>
            act(async () => {
              await request({ kind: "disconnect", organization, location: view });
              results(null);
              setView("mac");
              await refreshHosts();
            })
          }
        >
          {t("Disconnect server", "서버 연결 해제")}
        </Button>
      )}
      {result && (
        <>
          <ul>
            {result.results.map((r, index) => (
              <li key={`${r.id}-${r.at}-${index}`}>
                {new Date(r.at * 1000).toLocaleString()} · {r.value}
              </li>
            ))}
          </ul>
          {result.addons
            ?.filter((addon) => addon.enabled)
            .map((addon) => (
              <div key={addon.id}>
                <span>
                  {addon.topic} · {addon.id} · v{addon.revision}
                </span>{" "}
                <Button
                  variant="ghost"
                  disabled={busy}
                  onClick={() =>
                    act(async () => {
                      await rpc(view, {
                        kind: "addon",
                        request: { op: "disable", addon: addon.id },
                      });
                      await inspect(view);
                    })
                  }
                >
                  {t("Disable event handler", "이벤트 처리기 끄기")}
                </Button>
              </div>
            ))}
          {result.jobs.map((job) => (
            <p key={job.id}>
              {new Date(job.due * 1000).toLocaleString()}{" "}
              <Button
                disabled={busy}
                variant="ghost"
                onClick={() =>
                  act(async () => {
                    await rpc(view, { kind: "cancel", id: job.id });
                    await inspect(view);
                  })
                }
              >
                {t("Cancel job", "작업 취소")}
              </Button>
            </p>
          ))}
          {result.subscriptions.map((id) => (
            <form
              key={id}
              onSubmit={(e) => {
                e.preventDefault();
                const form = e.currentTarget;
                const eventText = String(new FormData(form).get("event"));
                void act(async () => {
                  const token = await requestToken(localStorage, [
                    organization,
                    view,
                    id,
                    eventText,
                  ]);
                  await rpc(view, {
                    kind: "event",
                    subscription: id,
                    id: token.id,
                    text: eventText,
                  });
                  token.accepted();
                  form.reset();
                  await inspect(view);
                });
              }}
            >
              <Label>
                {t("Event for journal", "일지에 보낼 이벤트")}
                <Input name="event" required maxLength={16384} />
              </Label>
              <Button disabled={busy} type="submit">
                {t("Record event", "이벤트 기록")}
              </Button>
              <Button
                disabled={busy}
                variant="ghost"
                onClick={() =>
                  act(async () => {
                    await rpc(view, { kind: "disable", id });
                    await inspect(view);
                  })
                }
              >
                {t("Turn off", "끄기")}
              </Button>
            </form>
          ))}
        </>
      )}
    </section>
  );
}
