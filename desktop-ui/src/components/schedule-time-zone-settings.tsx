import { ErrorLine } from "@/components/ui/error-line";
import { useText } from "@/features/organizations/language";
import { attempt } from "@/lib/attempt";
import { errorMessage } from "@/lib/error-text";
import { hidesOrg, useHide } from "@/lib/hide-mode";
import { setScheduleTimeZone } from "@/lib/host-routines";
import { currentOrg, useOrganizations } from "@/lib/orgs";
import { useState } from "react";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import { Input } from "./ui/input";
import { Select } from "./ui/select";

export function ScheduleTimeZoneSettings() {
  const t = useText();
  const hide = useHide();
  const organizations = useOrganizations().filter((org) => !hidesOrg(hide, org.id));
  const [organization, setOrganization] = useState(currentOrg);
  const [zone, setZone] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
  const [correctMigration, setCorrectMigration] = useState(false);
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState("");
  const [error, setError] = useState("");
  const selected = organizations.find((org) => org.id === organization)?.id;
  async function save() {
    if (!selected || !zone.trim()) return;
    setSaving(true);
    setResult("");
    setError("");
    await attempt(
      async () => {
        const changed = await setScheduleTimeZone(selected, zone.trim(), correctMigration);
        setResult(
          t(
            "Changed the time zone. Routines: {routines}, bot reports: {reports}.",
            "루틴 {routines}개와 봇 보고 {reports}개의 시간대를 변경했어요.",
            { routines: changed.routines, reports: changed.reports },
          ),
        );
      },
      (reason) =>
        setError(
          errorMessage(reason, {
            en: "Could not change the schedule time zone.",
            ko: "예약 시간대를 변경하지 못했어요.",
          }),
        ),
      () => setSaving(false),
    );
  }
  return (
    <section className="settings-section">
      <div className="settings-group-head">
        <div className="settings-head-group">
          <h3>{t("Schedule time zone", "예약 시간대")}</h3>
          <p className="settings-hint">
            {t(
              "Applies to the repeating routines and bot reports of the chosen organization. Scheduled days and local times stay the same.",
              "선택한 조직의 반복 루틴과 봇 보고에 적용합니다. 예약 요일과 현지 시각은 그대로입니다.",
            )}
          </p>
        </div>
      </div>
      <form
        className="settings-card"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <div className="settings-row">
          <Select
            label={t("Schedule organization", "예약 조직")}
            value={selected ?? ""}
            onValueChange={setOrganization}
            options={organizations.map((org) => ({ value: org.id, label: org.name }))}
          />
          <Input
            aria-label={t("IANA time zone", "IANA 시간대")}
            value={zone}
            onChange={(event) => setZone(event.target.value)}
            placeholder={"America/New_York" as const}
          />
          <Button type="submit" disabled={saving || !selected || !zone.trim()}>
            {t("Change all", "일괄 변경")}
          </Button>
        </div>
        <div className="settings-row">
          <Checkbox checked={correctMigration} onChange={setCorrectMigration}>
            {t(
              "Fix existing time zones that were set wrong during the upgrade",
              "업그레이드할 때 잘못 지정된 기존 시간대 바로잡기",
            )}
          </Checkbox>
        </div>
        {result && <output className="settings-hint px-4 pb-2">{result}</output>}
        <ErrorLine>{error}</ErrorLine>
      </form>
    </section>
  );
}
