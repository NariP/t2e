import { ErrorLine } from "@/components/ui/error-line";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { attempt } from "@/lib/attempt";
import { signals } from "@/lib/signals";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { Artifact } from "../artifacts/author";
import { library } from "../artifacts/client";
import { readProfileSection, writeProfileSection } from "../bridge/profile";
import { type Text, useDisplayLanguage, useText } from "../organizations/language";
import { type Names, addonName } from "./names";

export type AddonSettingKind = "boolean" | "enum" | "integer" | "string";
export type AddonSettingValue = boolean | string | number;
export type AddonSettingSpec = {
  key: string;
  label: string;
  kind: AddonSettingKind;
  choices?: string[];
  min?: number;
  max?: number;
  default: AddonSettingValue;
};
type ManifestWithSettings = Artifact["bundle"]["manifest"] & {
  settings?: AddonSettingSpec[];
};
type AddonSettingGroup = {
  packageId: string;
  name: string;
  names?: Names;
  settings: AddonSettingSpec[];
};
type AddonSettingsMap = Record<string, Record<string, AddonSettingValue>>;

const utf8Bytes = new TextEncoder();

function isSettingValue(value: unknown): value is AddonSettingValue {
  return typeof value === "boolean" || typeof value === "string" || typeof value === "number";
}

function normalizeSettingsMap(raw: unknown): AddonSettingsMap {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const result: AddonSettingsMap = {};
  for (const [pkg, entry] of Object.entries(raw)) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const fields: Record<string, AddonSettingValue> = {};
    for (const [key, val] of Object.entries(entry)) {
      if (isSettingValue(val)) fields[key] = val;
    }
    result[pkg] = fields;
  }
  return result;
}

function declaredGroups(rows: Artifact[]): AddonSettingGroup[] {
  const groups: AddonSettingGroup[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const manifest = row.bundle.manifest as ManifestWithSettings;
    if (
      manifest.kind !== "addon" ||
      !Array.isArray(manifest.settings) ||
      manifest.settings.length === 0
    )
      continue;
    const specs: AddonSettingSpec[] = [];
    for (const spec of manifest.settings) {
      const fullKey = `${manifest.packageId}\u0000${spec.key}`;
      if (seen.has(fullKey)) continue;
      seen.add(fullKey);
      specs.push(spec);
    }
    if (specs.length > 0) {
      groups.push({
        packageId: manifest.packageId,
        name: manifest.name.trim() || manifest.packageId,
        names: manifest.names,
        settings: specs,
      });
    }
  }
  return groups;
}

function resolveValue(
  values: AddonSettingsMap,
  packageId: string,
  spec: AddonSettingSpec,
): AddonSettingValue {
  const stored = values[packageId]?.[spec.key];
  if (stored === undefined || stored === null) return spec.default;
  switch (spec.kind) {
    case "boolean":
      return typeof stored === "boolean" ? stored : Boolean(spec.default);
    case "enum":
      return typeof stored === "string" && (spec.choices ?? []).includes(stored)
        ? stored
        : String(spec.default);
    case "integer":
      return typeof stored === "number" && Number.isSafeInteger(stored)
        ? stored
        : Number(spec.default);
    case "string":
      return typeof stored === "string" ? stored : String(spec.default);
  }
}

function validateInput(
  t: Text,
  spec: AddonSettingSpec,
  raw: string,
): { ok: true; value: number | string } | { ok: false; message: string } {
  if (spec.kind === "integer") {
    const trimmed = raw.trim();
    if (!/^-?\d+$/u.test(trimmed))
      return { ok: false, message: t("Enter a whole number.", "정수로 입력해 주세요.") };
    const parsed = Number(trimmed);
    if (!Number.isSafeInteger(parsed))
      return { ok: false, message: t("Enter a whole number.", "정수로 입력해 주세요.") };
    if (
      (spec.min !== undefined && parsed < spec.min) ||
      (spec.max !== undefined && parsed > spec.max)
    ) {
      if (spec.min !== undefined && spec.max !== undefined)
        return {
          ok: false,
          message: t(
            "Enter a whole number from {min} to {max}.",
            "{min}에서 {max} 사이의 정수로 입력해 주세요.",
            { min: spec.min, max: spec.max },
          ),
        };
      if (spec.min !== undefined)
        return {
          ok: false,
          message: t(
            "Enter a whole number of {min} or more.",
            "{min} 이상의 정수로 입력해 주세요.",
            { min: spec.min },
          ),
        };
      return {
        ok: false,
        message: t("Enter a whole number of {max} or less.", "{max} 이하의 정수로 입력해 주세요.", {
          max: spec.max ?? 0,
        }),
      };
    }
    return { ok: true, value: parsed };
  }
  if ([...raw].some((ch) => ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127))
    return {
      ok: false,
      message: t("Control characters are not allowed.", "제어 문자는 입력할 수 없어요."),
    };
  if (utf8Bytes.encode(raw).length > 512)
    return {
      ok: false,
      message: t("Enter 512 bytes or fewer.", "512바이트 이하로 입력해 주세요."),
    };
  return { ok: true, value: raw };
}

export function AddonSettingsSection() {
  const t = useText();
  const language = useDisplayLanguage();
  const [groups, setGroups] = useState<AddonSettingGroup[]>([]);
  const [values, setValues] = useState<AddonSettingsMap>({});
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<unknown>(null);
  const aliveRef = useRef(false);
  const loadGenRef = useRef(0);
  const saveQueueRef = useRef<Promise<void>>(Promise.resolve());

  const load = useEffectEvent(() => {
    const gen = ++loadGenRef.current;
    void attempt(
      async () => {
        await saveQueueRef.current;
        const [rows, saved] = await Promise.all([
          library.list(null),
          readProfileSection<AddonSettingsMap>("addon-settings"),
        ]);
        if (!aliveRef.current || gen !== loadGenRef.current) return;
        setGroups(declaredGroups(rows));
        setValues(normalizeSettingsMap(saved));
        setDrafts({});
        setFieldErrors({});
        setError(null);
      },
      (cause) => {
        if (!aliveRef.current || gen !== loadGenRef.current) return;
        setError(cause);
      },
    );
  });

  useEffect(() => {
    aliveRef.current = true;
    load();
    return () => {
      aliveRef.current = false;
    };
  }, []);

  signals.profileSync.useOn(load);
  signals.addonsChange.useOn(load);

  function persistSetting(packageId: string, spec: AddonSettingSpec, nextValue: AddonSettingValue) {
    setValues((prev) => ({
      ...prev,
      [packageId]: {
        ...(prev[packageId] ?? {}),
        [spec.key]: nextValue,
      },
    }));
    const nextWrite = saveQueueRef.current.then(async () => {
      const latest = normalizeSettingsMap(
        await readProfileSection<AddonSettingsMap>("addon-settings"),
      );
      const next: AddonSettingsMap = {
        ...latest,
        [packageId]: {
          ...(latest[packageId] ?? {}),
          [spec.key]: nextValue,
        },
      };
      await writeProfileSection("addon-settings", next);
      if (!aliveRef.current) return;
      setValues(next);
      setError(null);
    });
    saveQueueRef.current = nextWrite.catch((cause) => {
      if (aliveRef.current) setError(cause);
    });
  }

  function handleTextInput(packageId: string, spec: AddonSettingSpec, raw: string) {
    const rowKey = `${packageId}\u0000${spec.key}`;
    setDrafts((prev) => ({ ...prev, [rowKey]: raw }));
    const verdict = validateInput(t, spec, raw);
    if (!verdict.ok) {
      setFieldErrors((prev) => ({ ...prev, [rowKey]: verdict.message }));
      return;
    }
    setFieldErrors((prev) => {
      if (!(rowKey in prev)) return prev;
      const next = { ...prev };
      delete next[rowKey];
      return next;
    });
    persistSetting(packageId, spec, verdict.value);
  }

  function handleInputBlur(rowKey: string) {
    if (fieldErrors[rowKey]) return;
    setDrafts((prev) => {
      if (!(rowKey in prev)) return prev;
      const next = { ...prev };
      delete next[rowKey];
      return next;
    });
  }

  if (groups.length === 0 && !error) return null;

  return (
    <section className="settings-section" aria-label={t("Add-on settings", "애드온 설정")}>
      <div className="settings-group-head">
        <div className="settings-head-group">
          <h3>{t("Add-on settings", "애드온 설정")}</h3>
        </div>
      </div>
      <ErrorLine
        error={error}
        failed={t("Could not load add-on settings.", "애드온 설정을 불러오지 못했어요.")}
        onRetry={load}
      />
      {groups.map((group) => (
        <div key={group.packageId} className="settings-card overflow-hidden">
          <div className="border-b border-border px-4 py-2.5">
            <h4 className="text-sm font-semibold">{addonName(group, language)}</h4>
          </div>
          {group.settings.map((spec) => {
            const rowKey = `${group.packageId}\u0000${spec.key}`;
            const controlId = `addon-setting-${group.packageId}-${spec.key}`;
            const controlLabel = `${addonName(group, language)} · ${spec.label}`;
            const current = resolveValue(values, group.packageId, spec);
            const fieldError = fieldErrors[rowKey];
            return (
              <div key={spec.key} className="flex flex-col border-t border-border first:border-t-0">
                <div className="settings-row">
                  {spec.kind === "integer" || spec.kind === "string" ? (
                    <label htmlFor={controlId} className="settings-label">
                      {spec.label}
                    </label>
                  ) : (
                    <span className="settings-label">{spec.label}</span>
                  )}
                  {spec.kind === "boolean" && (
                    <Switch
                      checked={Boolean(current)}
                      label={controlLabel}
                      onChange={(checked) => persistSetting(group.packageId, spec, checked)}
                    />
                  )}
                  {spec.kind === "enum" && (
                    <Select
                      label={controlLabel}
                      value={String(current)}
                      onValueChange={(next) => persistSetting(group.packageId, spec, next)}
                      options={(spec.choices ?? []).map((choice) => ({
                        value: choice,
                        label: choice,
                      }))}
                    />
                  )}
                  {spec.kind === "integer" && (
                    <Input
                      id={controlId}
                      type="number"
                      step={1}
                      min={spec.min}
                      max={spec.max}
                      aria-label={controlLabel}
                      aria-invalid={Boolean(fieldError) || undefined}
                      value={drafts[rowKey] ?? String(current)}
                      onChange={(e) => handleTextInput(group.packageId, spec, e.target.value)}
                      onBlur={() => handleInputBlur(rowKey)}
                    />
                  )}
                  {spec.kind === "string" && (
                    <Input
                      id={controlId}
                      type="text"
                      maxLength={512}
                      aria-label={controlLabel}
                      aria-invalid={Boolean(fieldError) || undefined}
                      value={drafts[rowKey] ?? String(current)}
                      onChange={(e) => handleTextInput(group.packageId, spec, e.target.value)}
                      onBlur={() => handleInputBlur(rowKey)}
                    />
                  )}
                </div>
                {fieldError && (
                  <div className="px-4 pb-2">
                    <ErrorLine>{fieldError}</ErrorLine>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      ))}
    </section>
  );
}
