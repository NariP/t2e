import { Button } from "@/components/ui/button";
import { ErrorLine } from "@/components/ui/error-line";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { useText } from "@/features/organizations/language";
import { formatNumber as number } from "@/lib/format";
import type { PackJob, PackSummary } from "@/lib/ipc.generated";
import type { Controls } from "@/lib/language-packs";
import languages from "@/lib/pack-languages.json";
import { RefreshCw, Trash2 } from "lucide-react";
import { useId, useState } from "react";

const line = "flex flex-wrap items-center gap-1.5";
const hint = "text-[12.5px] font-normal text-muted-foreground";

function CreatePack({ controls, guide }: { controls: Controls; guide: boolean }) {
  const t = useText();
  const [code, pick] = useState("ja");
  const [typed, type] = useState("");
  const id = useId();
  const available = languages.filter(
    (lang) => !controls.status?.packs.some((pack) => pack.code === lang.code),
  );
  const selected = available.find((item) => item.code === code);
  const manual = code === "manual";
  const name = manual ? typed.trim() : selected?.name;
  const options = available.map((item) => ({
    value: item.code,
    label: `${item.name} · ${item.english}`,
  }));
  const label = t("Choose a language", "언어 고르기");
  options.push({ value: "manual", label: t("Enter manually", "직접 입력") });
  return (
    <div className={line}>
      <div className="min-w-[150px] max-w-[220px]">
        <Select
          small
          label={label}
          options={options}
          value={manual ? code : (selected?.code ?? "")}
          onValueChange={pick}
        />
      </div>
      {manual && (
        <div className="flex items-center gap-1.5">
          <label className="text-[13px]" htmlFor={id}>
            {t("Language name", "언어 이름")}
          </label>
          <Input
            id={id}
            className="h-8 w-36"
            value={typed}
            maxLength={64}
            onChange={(e) => type(e.target.value)}
          />
        </div>
      )}
      <Button
        size="sm"
        variant={guide ? "outline" : "default"}
        disabled={!name || controls.busy || !controls.status?.connected}
        onClick={() => {
          if (name) controls.start("create", { code: selected?.code ?? "", name });
        }}
      >
        {t("Create language pack", "언어팩 만들기")}
      </Button>
    </div>
  );
}

function Finished({ pack, controls }: { pack: PackSummary; controls: Controls }) {
  const t = useText();
  const again = t("Make again", "다시 만들기");
  const remove = t("Delete", "지우기");
  const disabled = controls.busy || !!controls.status?.job;
  return (
    <div className={line}>
      <span className="break-words">
        {t("{name} · {n} sentences", "{name} · {n}문장", {
          name: pack.name,
          n: number(pack.translated),
        })}
      </span>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={t("Make {name} again", "{name} 다시 만들기", { name: pack.name })}
        title={again}
        disabled={disabled || !controls.status?.connected}
        onClick={() => controls.start("rebuild", pack)}
      >
        <RefreshCw />
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={t("Delete {name}", "{name} 지우기", { name: pack.name })}
        title={remove}
        disabled={disabled}
        onClick={() => controls.remove(pack.code)}
      >
        <Trash2 />
      </Button>
    </div>
  );
}

function Idle({ controls, guide, runner }: { controls: Controls; guide: boolean; runner: string }) {
  const t = useText();
  const status = controls.status;
  if (!status) return null;
  const n = number(status.total);
  const help = guide
    ? t(
        "Another language? {runner} translates {n} sentences in a few minutes.",
        "다른 언어가 필요하세요? 연결한 {runner}로 문장 {n}개를 번역해요. 몇 분 걸려요.",
        { runner, n },
      )
    : t(
        "Use AI to create a language pack. {n} sentences take a few minutes.",
        "AI로 언어팩을 만들어 써요. 문장 {n}개, 몇 분 걸려요.",
        { n },
      );
  return (
    <>
      <div className="min-w-0 flex-1">
        {!guide && <span>{t("Other languages", "다른 언어")}</span>}
        <div className={hint}>
          {(!status.packs.length || guide) && <div>{help}</div>}
          {!guide &&
            status.packs.map((pack) => (
              <Finished key={pack.code} pack={pack} controls={controls} />
            ))}
          {!status.connected && <div>{t("Connect an AI first.", "먼저 AI를 연결해 주세요.")}</div>}
        </div>
      </div>
      <CreatePack controls={controls} guide={guide} />
    </>
  );
}

function Meter({ job }: { job: PackJob }) {
  return (
    <div
      className="h-1.5 min-w-28 flex-1 overflow-hidden rounded-md bg-secondary"
      role="progressbar"
      tabIndex={0}
      aria-label={job.name}
      aria-valuemin={0}
      aria-valuenow={job.done}
      aria-valuemax={job.total}
    >
      <div
        className="h-full bg-brand"
        style={{ width: `${(job.done * 100) / Math.max(1, job.total)}%` }}
      />
    </div>
  );
}

function Running({ job, controls, small }: { job: PackJob; controls: Controls; small: boolean }) {
  const t = useText();
  const progress = `${number(job.done)} / ${number(job.total)}`;
  return (
    <>
      <div className="min-w-0 flex-1">
        {!small && t("Other languages", "다른 언어")}
        <div className={hint}>
          {t("Creating the {name} language pack…", "{name} 언어팩 만드는 중…", { name: job.name })}{" "}
          · {progress}
        </div>
      </div>
      <div className="flex min-w-48 flex-1 items-center gap-1.5">
        <Meter job={job} />
        {!small && (
          <Button size="sm" variant="outline" disabled={controls.busy} onClick={controls.cancel}>
            {t("Cancel", "취소")}
          </Button>
        )}
      </div>
    </>
  );
}

function Unfinished({ job, controls }: { job: PackJob; controls: Controls }) {
  const t = useText();
  return (
    <>
      <div className="min-w-0 flex-1">
        {t("Other languages", "다른 언어")}
        <div className="text-[12.5px] font-normal text-destructive">
          {t(
            "The {name} language pack is unfinished. Saved {n} sentences.",
            "{name} 언어팩을 다 만들지 못했어요. {n}개까지 저장했어요.",
            { name: job.name, n: number(job.done) },
          )}
        </div>
        {!controls.status?.connected && (
          <div className={hint}>{t("Connect an AI first.", "먼저 AI를 연결해 주세요.")}</div>
        )}
      </div>
      <div className={line}>
        <Button
          size="sm"
          variant="outline"
          disabled={controls.busy || !controls.status?.connected}
          onClick={() => controls.start("resume", job)}
        >
          {t("Continue", "이어서 만들기")}
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={controls.busy}
          onClick={() => controls.remove(job.code)}
        >
          {t("Delete", "지우기")}
        </Button>
      </div>
    </>
  );
}

function Update({ pack, controls }: { pack: PackSummary; controls: Controls }) {
  const t = useText();
  const n = number(pack.missing);
  return (
    <div className="flex flex-wrap items-center justify-between gap-1.5">
      <div className={hint}>
        {t("New text in {n} places is shown in English.", "새 문장 {n}곳이 영어로 보여요.", { n })}
      </div>
      <Button
        size="sm"
        variant="outline"
        disabled={controls.busy || !controls.status?.connected}
        onClick={() => controls.start("update", pack)}
      >
        {t("Translate {n}", "{n}곳 번역하기", { n })}
      </Button>
    </div>
  );
}

function Contents({
  controls,
  guide,
  runner,
}: { controls: Controls; guide: boolean; runner: string }) {
  const t = useText();
  const job = controls.status?.job;
  if (controls.loading) return <output>{t("Loading…", "불러오는 중…")}</output>;
  if (job?.running) return <Running job={job} controls={controls} small={guide} />;
  if (job) return <Unfinished job={job} controls={controls} />;
  if (!controls.status) return <span>{t("Other languages", "다른 언어")}</span>;
  return <Idle controls={controls} guide={guide} runner={runner} />;
}

export function PackRow({
  controls,
  guide = false,
  later = false,
  runner = "AI",
}: { controls: Controls; guide?: boolean; later?: boolean; runner?: string }) {
  const t = useText();
  const { status, ready, error } = controls;
  const active = status?.packs.find((pack) => pack.code === status.active);
  const finished = status?.packs.find((pack) => pack.code === ready);
  const problem = error || status?.error;
  if (later && !status?.job?.running) return null;
  const update = !guide && !status?.job && active && active.missing > 0;
  return (
    <div className={guide ? "mt-4 grid w-full gap-2" : "settings-row flex-wrap"}>
      <Contents controls={controls} guide={guide} runner={runner} />
      {update && (
        <div className="basis-full">
          <Update pack={active} controls={controls} />
        </div>
      )}
      {problem && <ErrorLine>{problem}</ErrorLine>}
      {finished && status?.active !== ready && (
        <output className={hint}>
          {t("The {name} language pack is ready.", "{name} 언어팩이 준비됐어요.", {
            name: finished.name,
          })}
        </output>
      )}
    </div>
  );
}
