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
import { attempt } from "@/lib/attempt";
import { errorMessage, ignoreOptional } from "@/lib/error-text";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Radio, RadioGroup } from "./ui/radio-group";
import "./worker-locations.css";

type Binding = NonNullable<WorkerState["addons"]>[number];
type State = WorkerState;
type EventAddon = { id: string; name: string; revision: number; entry: string };
const operations: [Operation, string][] = [
  ["record", "일지 기록"],
  ["githubAccount", "GitHub 계정 확인"],
  ["browserSite", "현재 브라우저 사이트 조회"],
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
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  useEffect(() => {
    let live = true;
    setState(null);
    ignoreOptional(
      library.list({ organization: org }).then((items) => {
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
        if (live) setError(errorMessage(e, "실행 위치를 불러오지 못했어요."));
      },
    );
    return () => {
      live = false;
    };
  }, [org, addonPlace]);
  async function act(work: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    setStatus("");
    await attempt(
      work,
      (e) => setError(errorMessage(e, "실행 위치를 바꾸지 못했어요.")),
      () => {
        lock.current = false;
        setBusy(false);
      },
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
      setStatus(placeable ? `${nameOf(selected)}에 저장했어요` : "저장했어요");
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
  return (
    <section className="worker-locations" aria-label="AI 없이 도는 루틴과 상시 애드온">
      <h3>AI 없이 도는 루틴과 상시 애드온</h3>
      {error && (
        <p role="alert" className="workspace-error">
          {error}
        </p>
      )}
      {status && <output>{status}</output>}
      <form className="worker-form" aria-label="예약 루틴 만들기" onSubmit={submit}>
        <Choices
          label="동작"
          value={operation}
          onChange={(value) => setOperation(value as Operation)}
          items={operations}
        />
        {operation !== "githubAccount" && (
          <label>
            {operation === "record" ? "기록" : "연결된 Chrome 프로필 ID"}
            <Input
              required
              maxLength={operation === "record" ? 16384 : 128}
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
          </label>
        )}
        <label>
          시작 시각
          <Input
            type="datetime-local"
            step={1}
            required
            value={start}
            onChange={(e) => setStart(e.target.value)}
          />
        </label>
        <label>
          반복 간격(분)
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
            label="실행할 위치"
            value={selected}
            onChange={setTarget}
            items={possible.map((place) => [place.id, placeName(place)])}
          />
        )}
        {!possible.length && operation === "githubAccount" && (
          <p className="worker-note">
            {remote
              ? "클라우드 서버에서 GitHub 계정을 연결한 뒤 결과를 새로고침하세요."
              : "GitHub 계정을 연결한 뒤 다시 보내세요."}
          </p>
        )}
        <Button type="submit" disabled={busy || !selected}>
          루틴 저장
        </Button>
      </form>
      <div className="worker-form" aria-label="상시 애드온">
        {addonPlaceable && (
          <Choices
            label="상시 애드온 위치"
            value={addonPlace}
            onChange={setAddonPlace}
            items={journalPlaces.map((place) => [place.id, placeName(place)])}
          />
        )}
        {!addons.length && (
          <p className="worker-note">
            일지 이벤트를 처리하는 애드온을 설치하면 여기서 켤 수 있어요.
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
                {enabled ? `${addon.name} 끄기` : `${addon.name} 켜기`}
              </Button>
            </div>
          );
        })}
      </div>
      <div className="worker-form" aria-label="워커 결과">
        {remote && (
          <Choices
            label="결과를 볼 위치"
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
            결과 새로고침
          </Button>
        </div>
        {state && (
          <>
            <ul className="worker-results" aria-label="처리 결과">
              {state.results.map((row, index) => (
                <li key={`${row.id}-${row.at}-${index}`}>
                  {new Date(row.at * 1000).toLocaleString()} · {row.value}
                </li>
              ))}
            </ul>
            {state.jobs.map((job) => (
              <div key={job.id} className="worker-row">
                <span>예약 {new Date(job.due * 1000).toLocaleString()}</span>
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
                  예약 취소
                </Button>
              </div>
            ))}
          </>
        )}
      </div>
    </section>
  );
}
