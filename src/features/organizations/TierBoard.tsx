import { type FormEvent, useState } from "react";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import { Select } from "../../components/ui/select";
import { type RunnerId, runnerChoices } from "../onboarding/model";
import { useText } from "./language";
import { type Preferences, type Tier, setTier, tierNames } from "./preferences";
import { updatePreferences } from "./preferences-store";

export function TierBoard({ value }: { value: Preferences }) {
  const t = useText();
  const [tier, chooseTier] = useState<Tier>("lead");
  const [runner, chooseRunner] = useState<RunnerId>(runnerChoices[0].id);
  const [notice, setNotice] = useState("");
  const cell = value.tiers[tier]?.[runner];
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    const choice = {
      model: String(data.get("model") ?? ""),
      effort: String(data.get("effort") ?? ""),
    };
    try {
      await updatePreferences((s) => setTier(s, tier, runner, choice));
      setNotice(t("Model grade saved", "모델 등급을 저장했어요"));
    } catch (error) {
      setNotice(String(error));
    }
  }
  return (
    <form onSubmit={save}>
      <fieldset>
        <legend>{t("Bot model grades", "봇 모델 등급표")}</legend>
        <Label>
          {t("Task grade", "작업 등급")}{" "}
          <Select
            value={tier}
            onChange={(e) => {
              const next = tierNames.find((k) => k === e.target.value);
              if (next) chooseTier(next);
              setNotice("");
            }}
          >
            {tierNames.map((k) => (
              <option key={k} value={k}>
                {k}
              </option>
            ))}
          </Select>
        </Label>
        <Label>
          {t("Grade runner", "등급 실행기")}{" "}
          <Select
            value={runner}
            onChange={(e) => {
              const next = runnerChoices.find((r) => r.id === e.target.value);
              if (next) chooseRunner(next.id);
              setNotice("");
            }}
          >
            {runnerChoices.map((k) => (
              <option key={k.id} value={k.id}>
                {k.name}
              </option>
            ))}
          </Select>
        </Label>
        <Label>
          {t("Grade model", "등급 모델")}{" "}
          <Input
            key={`${tier}-${runner}-${cell?.model}`}
            name="model"
            defaultValue={cell?.model ?? ""}
            placeholder={value.models[runner] || t("CLI default", "CLI 기본값")}
          />
        </Label>
        <Label>
          {t("Grade effort", "등급 추론 강도")}{" "}
          <Input
            key={`${tier}-${runner}-${cell?.effort}`}
            name="effort"
            defaultValue={cell?.effort ?? ""}
          />
        </Label>
        <Button type="submit">{t("Save grade", "등급 저장")}</Button>
      </fieldset>
      {notice && <output>{notice}</output>}
    </form>
  );
}
