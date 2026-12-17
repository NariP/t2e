import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input, Textarea } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import type { Asset } from "../storage/WorkspaceMedia";
import { type Engine, type Request, canReference, startingChoices } from "./engine";

const today = () => Math.floor(Date.now() / 1000);
type FormProps = {
  org: string;
  thread: string;
  engine: Engine;
  ko: boolean;
  busy: boolean;
  submit: (r: Omit<Request, "account">) => void;
};
export function Composer({ org, thread, engine, ko, busy, submit }: FormProps) {
  const t = (en: string, kr: string) => (ko ? kr : en);
  const [kind, select] = useState(engine.makes[0]?.kind ?? "");
  const make = engine.makes.find((m) => m.kind === kind);
  const starting = startingChoices(make);
  const [model, changeModel] = useState(starting.model);
  const [prompt, setPrompt] = useState("");
  const [ratio, setRatio] = useState("1:1");
  const [duration, setDuration] = useState(starting.duration);
  const [resolution, setResolution] = useState(starting.resolution);
  const [schedule, setTime] = useState("");
  const [files, setFiles] = useState<Asset[]>([]);
  const [refs, setRefs] = useState<Asset[]>([]);
  const [error, fail] = useState("");
  useEffect(() => {
    let active = true;
    void invoke<Asset[]>("media_list", { thread })
      .then((v) => {
        if (active) setFiles(v);
      })
      .catch((e) => {
        if (active) fail(String(e));
      });
    return () => {
      active = false;
    };
  }, [thread]);
  function changeKind(next: string) {
    const choices = startingChoices(engine.makes.find((m) => m.kind === next));
    select(next);
    changeModel(choices.model);
    setDuration(choices.duration);
    setResolution(choices.resolution);
    setRefs([]);
  }
  return (
    <form
      className="flex flex-col items-start gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        submit({
          organization: org,
          thread,
          connector: engine.connector,
          revision: engine.revision,
          kind,
          model,
          prompt,
          ratio,
          duration,
          resolution,
          schedule: schedule ? Math.floor(new Date(schedule).getTime() / 1000) : today(),
          references: refs.map(({ name, digest }) => ({ name, digest })),
        });
      }}
    >
      <Label className="flex w-full flex-col gap-1.5 text-[13px] font-medium">
        {t("Media type", "생성 유형")}
        <Select
          label={t("Media type", "생성 유형")}
          value={kind}
          onValueChange={changeKind}
          options={engine.makes.map((m) => ({ value: m.kind, label: m.kind }))}
        />
      </Label>
      <Label className="flex w-full flex-col gap-1.5 text-[13px] font-medium">
        {t("Model", "모델")}
        <Input
          value={model}
          required
          maxLength={120}
          list={`${engine.connector}-models`}
          onChange={(e) => changeModel(e.currentTarget.value)}
        />
        <datalist id={`${engine.connector}-models`}>
          {make?.models.map((v) => (
            <option key={v} value={v} />
          ))}
        </datalist>
      </Label>
      <Label className="flex w-full flex-col gap-1.5 text-[13px] font-medium">
        {t("Generation prompt", "생성 프롬프트")}
        <Textarea
          maxLength={3000}
          required
          value={prompt}
          onChange={(e) => setPrompt(e.currentTarget.value)}
        />
      </Label>
      {kind !== "audio" && (
        <Label className="flex w-full flex-col gap-1.5 text-[13px] font-medium">
          {t("Aspect ratio", "화면 비율")}
          <Select
            label={t("Aspect ratio", "화면 비율")}
            value={ratio}
            onValueChange={setRatio}
            options={engine.ratios.map((v) => ({ value: v, label: v }))}
          />
        </Label>
      )}
      {make?.duration && (
        <Label className="flex w-full flex-col gap-1.5 text-[13px] font-medium">
          {t("Duration (seconds)", "영상 길이(초)")}
          <Input
            type="number"
            min={make.duration.min}
            max={make.duration.max}
            value={duration}
            onChange={(e) => setDuration(e.currentTarget.valueAsNumber)}
          />
        </Label>
      )}
      {make && make.resolutions.length > 0 && (
        <Label className="flex w-full flex-col gap-1.5 text-[13px] font-medium">
          {t("Resolution", "해상도")}
          <Select
            label={t("Resolution", "해상도")}
            value={resolution}
            onValueChange={setResolution}
            options={make.resolutions.map((v) => ({ value: v, label: v }))}
          />
        </Label>
      )}
      {make &&
        make.references > 0 &&
        files
          .filter((file) => canReference(kind, file.name))
          .map((file) => (
            <Checkbox
              key={file.digest + file.name}
              checked={refs.includes(file)}
              disabled={!refs.includes(file) && refs.length >= make.references}
              onChange={(checked) =>
                setRefs(checked ? [...refs, file] : refs.filter((v) => v !== file))
              }
            >
              {t("Reference", "참조")} · {file.name}
            </Checkbox>
          ))}
      <Label className="flex w-full flex-col gap-1.5 text-[13px] font-medium">
        {t("Schedule generation", "생성 예약")}
        <Input
          type="datetime-local"
          value={schedule}
          onChange={(e) => setTime(e.currentTarget.value)}
        />
      </Label>
      {error && (
        <p role="alert" className="text-[13px] text-destructive">
          {error}
        </p>
      )}
      <Button type="submit" disabled={busy || !prompt.trim()}>
        {t("Review generation", "생성 요청 검토")}
      </Button>
    </form>
  );
}
