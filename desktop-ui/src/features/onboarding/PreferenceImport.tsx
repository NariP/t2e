import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { attempt } from "@/lib/attempt";
import { useState } from "react";
import { defaults } from "../organizations/preferences";
import { updatePreferences, usePreferences } from "../organizations/preferences-store";
import { preferenceValue, setPreferenceValue } from "../organizations/settings-catalog";

export function PreferenceImport({ values, ko }: { values: Record<string, string>; ko: boolean }) {
  const { value: current } = usePreferences();
  const [included, choose] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);
  const [result, report] = useState("");
  if (!current) return null;
  const baseline = defaults();
  const rows = Object.entries(values).map(([key, value]) => {
    const previous = preferenceValue(current, key);
    return {
      key,
      value,
      previous,
      checked: included[key] ?? (previous === preferenceValue(baseline, key) && previous !== value),
    };
  });
  async function save() {
    setBusy(true);
    await attempt(
      async () => {
        const selected = rows.filter((r) => r.checked);
        await updatePreferences((state) =>
          selected.reduce((s, r) => {
            if (preferenceValue(state, r.key) !== r.previous)
              throw Error(
                ko
                  ? "설정이 바뀌었어요. 값을 다시 확인하세요."
                  : "A preference changed. Review the current value again.",
              );
            return setPreferenceValue(s, r.key, r.value);
          }, state),
        );
        choose({});
        report(
          ko
            ? `설정 ${selected.length}개를 적용했어요.`
            : `Applied ${selected.length} preferences.`,
        );
      },
      async (e) => {
        report(String(e));
      },
      async () => {
        setBusy(false);
      },
    );
  }
  return (
    <fieldset className="flex flex-col items-start gap-3 self-stretch rounded-lg border border-border p-3">
      <legend className="px-1 text-[13px] font-medium">
        {ko ? "백업의 설정" : "Backup preferences"}
      </legend>
      {rows.map((r) => (
        <Checkbox
          key={r.key}
          checked={r.checked}
          disabled={busy}
          onChange={(checked) => choose({ ...included, [r.key]: checked })}
        >
          {r.key} · {r.previous} → {r.value}
        </Checkbox>
      ))}
      <Button variant="outline" disabled={busy || !rows.some((r) => r.checked)} onClick={save}>
        {ko ? "선택한 설정 적용" : "Apply selected preferences"}
      </Button>
      {result && <output className="text-[13px] text-muted-foreground">{result}</output>}
    </fieldset>
  );
}
