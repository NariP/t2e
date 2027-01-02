import { ErrorLine } from "@/components/ui/error-line";
import { library } from "@/features/artifacts/client";
import {
  MAC,
  type Operation,
  type WorkerState,
  locationOptions,
  operationInput,
  placeName,
  refreshWorkerLocations,
  requestToken,
  servers,
  useWorkerLocations,
  worker,
  workerRun,
} from "@/features/jobs/worker";
import { type Text, useText } from "@/features/organizations/language";
import { errorMessage, ignoreOptional } from "@/lib/error-text";
import { formatDateTime } from "@/lib/format";
import { useAction } from "@/lib/use-action";
import { type FormEvent, useEffect, useState } from "react";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Radio, RadioGroup } from "./ui/radio-group";
import "./worker-locations.css";

type Binding = NonNullable<WorkerState["addons"]>[number];
type State = WorkerState;
type EventAddon = { id: string; name: string; revision: number; entry: string };
const accountService = "GitHub";
const operations = (t: Text): [Operation, string][] => [
  ["record", t("Journal entry", "일지 기록")],
  [
    "githubAccount",
    t("Check the {service} account", "{service} 계정 확인", { service: accountService }),
  ],
  ["browserSite", t("Look up the current browser site", "현재 브라우저 사이트 조회")],
];

function Choices({
  label,
  value,
  onChange,
  items,
  disabled,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  items: [string, string][];
  disabled?: boolean;
}) {
  return (
    <fieldset className="worker-field">
      <legend>{label}</legend>
      <RadioGroup
        className="worker-choices"
        label={label}
        value={value}
        onValueChange={onChange}
        disabled={disabled}
      >
        {items.map(([id, name]) => (
          <Radio key={id} value={id}>
            {name}
          </Radio>
        ))}
      </RadioGroup>
    </fieldset>
  );
}

export function WorkerLocations({ org }: { org: string }) {
  const t = useText();
  const locations = useWorkerLocations(org);
  const remote = servers(locations).length > 0;
  const [addons, setAddons] = useState<EventAddon[]>([]);
  const [operation, setOperation] = useState<Operation>("record");
  const [text, setText] = useState("");
  const [start, setStart] = useState("");
  const [every, setEvery] = useState("60");
  const [target, setTarget] = useState(MAC);
  const [addonChoice, setAddonPlace] = useState(MAC);
  const [bindings, setBindings] = useState<Binding[] | null>(null);
  const [viewChoice, setView] = useState(MAC);
  const known = (id: string) => (locations.some((row) => row.id === id) ? id : MAC);
  const addonPlace = known(addonChoice);
  const view = known(viewChoice);
  const [state, setState] = useState<State | null>(null);
  const [status, setStatus] = useState("");
  const { busy, error, run: execute, setError } = useAction("");
  useEffect(() => {
    let live = true;
    setState(null);
    ignoreOptional(
      library.list({ org }).then((items) => {
        if (!live) return;
        setAddons(
          items.flatMap((item) => {
            const scripts = item.bundle.manifest.scripts ?? [];
            const entry = scripts.find(
              (path) =>
                (item.bundle.files[path] as { type?: string } | undefined)?.type === "journalEvent",
            );
            return item.origin && item.bundle.manifest.kind === "addon" && entry
              ? [{ id: item.id, name: item.bundle.manifest.name, revision: item.revision, entry }]
              : [];
          }),
        );
      }),
    );
    return () => {
      live = false;
    };
  }, [org]);
  useEffect(() => {
    let live = true;
    setBindings(null);
    workerRun<State>(org, addonPlace, { kind: "state" }).then(
      (value) => {
        if (live) setBindings(value.addons ?? []);
      },
      (e) => {
        if (live)
          setError(
            errorMessage(e, {
              en: "Could not load where things run.",
              ko: "실행 위치를 불러오지 못했어요.",
            }),
          );
      },
    );
    return () => {
      live = false;
    };
  }, [setError, org, addonPlace]);
  async function act(work: () => Promise<void>) {
    setStatus("");
    await execute(work, (e) =>
      errorMessage(e, {
        en: "Could not change where things run.",
        ko: "실행 위치를 바꾸지 못했어요.",
      }),
    );
  }
  const nameOf = (id: string) => {
    const place = locations.find((row) => row.id === id);
    return place ? placeName(place) : id;
  };
  async function inspect(location: string) {
    setView(location);
    setState(await workerRun<State>(org, location, { kind: "state" }));
  }
  const possible = locationOptions(locations, operation);
  const selected = possible.some((o) => o.id === target) ? target : (possible[0]?.id ?? "");
  const journalPlaces = locations.filter((row) => row.capabilities.journal);
  const placeable = servers(possible).length > 0;
  const addonPlaceable = servers(journalPlaces).length > 0;
  function submit(e: FormEvent) {
    e.preventDefault();
    void act(async () => {
      const schedule = {
        kind: "routine",
        at: Math.floor(new Date(start).getTime() / 1000),
        everySeconds: Number(every) * 60,
      };
      const input = { kind: "submit", operation: operationInput(operation, text), when: schedule };
      const token = await requestToken([org, selected, input]);
      await workerRun(org, selected, { ...input, id: token.id });
      token.accepted();
      setText("");
      setStatus(
        placeable
          ? t("Saved to {place}", "{place}에 저장했어요", { place: nameOf(selected) })
          : t("Saved", "저장했어요"),
      );
      await inspect(selected);
    });
  }
  function toggleAddon(addon: EventAddon, enabled: boolean) {
    void act(async () => {
      if (enabled)
        await workerRun(org, addonPlace, {
          kind: "addon",
          request: { op: "disable", addon: addon.id },
        });
      else
        await worker({
          kind: "bindAddon",
          organization: org,
          location: addonPlace,
          addon: addon.id,
          revision: addon.revision,
          entry: addon.entry,
        });
      const next = await workerRun<State>(org, addonPlace, { kind: "state" });
      setBindings(next.addons ?? []);
    });
  }
  const sectionTitle = t(
    "Routines that run without AI and always-on add-ons",
    "AI 없이 도는 루틴과 상시 애드온",
  );
  return (
    <section className="worker-locations" aria-label={sectionTitle}>
      <h3>{sectionTitle}</h3>
      <ErrorLine>{error}</ErrorLine>
      {status && <output>{status}</output>}
      <form
        className="worker-form"
        aria-label={t("Make a scheduled routine", "예약 루틴 만들기")}
        onSubmit={submit}
      >
        <Choices
          label={t("Action", "동작")}
          value={operation}
          onChange={(value) => setOperation(value as Operation)}
          items={operations(t)}
        />
        {operation !== "githubAccount" && (
          <label>
            {operation === "record"
              ? t("Entry", "기록")
              : t("Connected Chrome profile ID", "연결된 Chrome 프로필 ID")}
            <Input
              required
              maxLength={operation === "record" ? 16384 : 128}
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
          </label>
        )}
        <label>
          {t("Start time", "시작 시각")}
          <Input
            type="datetime-local"
            step={1}
            required
            value={start}
            onChange={(e) => setStart(e.target.value)}
          />
        </label>
        <label>
          {t("Repeat every (minutes)", "반복 간격(분)")}
          <Input
            type="number"
            min={1}
            max={525600}
            required
            value={every}
            onChange={(e) => setEvery(e.target.value)}
          />
        </label>
        {placeable && (
          <Choices
            label={t("Where to run", "실행할 위치")}
            value={selected}
            onChange={setTarget}
            items={possible.map((place) => [place.id, placeName(place)])}
          />
        )}
        {!possible.length && operation === "githubAccount" && (
          <p className="worker-note">
            {remote
              ? t(
                  "Connect a {service} account on the cloud server and refresh the results.",
                  "클라우드 서버에서 {service} 계정을 연결한 뒤 결과를 새로고침하세요.",
                  { service: accountService },
                )
              : t(
                  "Connect a {service} account and try sending again.",
                  "{service} 계정을 연결한 뒤 다시 보내세요.",
                  { service: accountService },
                )}
          </p>
        )}
        <Button type="submit" disabled={busy || !selected}>
          {t("Save routine", "루틴 저장")}
        </Button>
      </form>
      <div className="worker-form" aria-label={t("Always-on add-ons", "상시 애드온")}>
        {addonPlaceable && (
          <Choices
            label={t("Where always-on add-ons run", "상시 애드온 위치")}
            value={addonPlace}
            onChange={setAddonPlace}
            items={journalPlaces.map((place) => [place.id, placeName(place)])}
          />
        )}
        {!addons.length && (
          <p className="worker-note">
            {t(
              "Install an add-on that handles journal events to turn it on here.",
              "일지 이벤트를 처리하는 애드온을 설치하면 여기서 켤 수 있어요.",
            )}
          </p>
        )}
        {addons.map((addon) => {
          const enabled = !!bindings?.some((b) => b.id === addon.id && b.enabled);
          return (
            <div key={addon.id} className="worker-row">
              <span>{addon.name}</span>
              <Button
                variant="outline"
                size="sm"
                disabled={busy || !bindings}
                onClick={() => toggleAddon(addon, enabled)}
              >
                {enabled
                  ? t("Turn off {name}", "{name} 끄기", { name: addon.name })
                  : t("Turn on {name}", "{name} 켜기", { name: addon.name })}
              </Button>
            </div>
          );
        })}
      </div>
      <div className="worker-form" aria-label={t("Worker results", "워커 결과")}>
        {remote && (
          <Choices
            label={t("Where to view results", "결과를 볼 위치")}
            value={view}
            onChange={(value) => {
              setView(value);
              setState(null);
            }}
            items={locations.map((place) => [place.id, placeName(place)])}
          />
        )}
        <div className="worker-row">
          <Button
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() =>
              act(async () => {
                await inspect(view);
                refreshWorkerLocations();
              })
            }
          >
            {t("Refresh results", "결과 새로고침")}
          </Button>
        </div>
        {state && (
          <>
            <ul className="worker-results" aria-label={t("Results", "처리 결과")}>
              {state.results.map((row, index) => (
                <li key={`${row.id}-${row.at}-${index}`}>
                  {formatDateTime(row.at * 1000)} · {row.value}
                </li>
              ))}
            </ul>
            {state.jobs.map((job) => (
              <div key={job.id} className="worker-row">
                <span>
                  {t("Scheduled {time}", "예약 {time}", { time: formatDateTime(job.due * 1000) })}
                </span>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  onClick={() =>
                    act(async () => {
                      await workerRun(org, view, { kind: "cancel", id: job.id });
                      await inspect(view);
                    })
                  }
                >
                  {t("Cancel schedule", "예약 취소")}
                </Button>
              </div>
            ))}
          </>
        )}
      </div>
    </section>
  );
}
