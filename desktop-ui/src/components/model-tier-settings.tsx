import { ErrorLine } from "@/components/ui/error-line";
import { type Text, useText } from "@/features/organizations/language";
import { DEFAULT_TIER_PRESET, type TierPresetList } from "@/features/organizations/tier-presets";
import { attempt } from "@/lib/attempt";
import { useBots } from "@/lib/bots";
import { errorMessage } from "@/lib/error-text";
import { TIER_KEYS, type TierKey, type TierTable, modelLabel, tiers } from "@/lib/model-tiers";
import { PROVIDERS, type Provider, isProvider, providerName } from "@/lib/providers";
import tierDefaults from "@/lib/tier-defaults.json";
import { type ModelChoice, call, nativeWorkspace, remoteWorkspace } from "@/lib/workspace";
import { useEffect, useMemo, useState } from "react";
import { BotTierPresets } from "./bot-tier-presets";
import { type PresetChange, TierPresetBar } from "./tier-preset-bar";
import { Button } from "./ui/button";
import { Select } from "./ui/select";
import { notify } from "./ui/toast";

const runnerOptions = PROVIDERS.map((value) => ({ value, label: providerName(value, true) }));
const CLAUDE_EFFORTS = ["", "low", "medium", "high", "xhigh", "max"];
const CODEX_EFFORTS = ["low", "medium", "high", "xhigh"];
const effortOptions = (list: string[]) => list.map((v) => ({ value: v, label: v || "기본" }));
function families(models: ModelChoice[] | null, t: Text) {
  const seen = new Set<string>(["opus", "sonnet", "haiku"]);
  for (const m of models ?? []) {
    const f = /^claude-([a-z]+)-/.exec(m.id)?.[1];
    if (f) seen.add(f);
  }
  return [...seen].map((f) => ({ value: f, label: modelLabel(f, t) }));
}

const defaultTiers = Object.fromEntries(
  TIER_KEYS.map((key) => [key, { preferred: PROVIDERS[0], ...tierDefaults[key] }]),
) as TierTable;
const same = (a: unknown, b: unknown) => canonical(a) === canonical(b);
const canonical = (value: unknown) =>
  JSON.stringify(value, (_, item) =>
    item && typeof item === "object"
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b)))
      : item,
  );

let cachedTierTable: TierTable | null = null;
const onlyDefault: TierPresetList = {
  presets: [{ id: DEFAULT_TIER_PRESET, name: "기본" }],
  bots: {},
};
const cachedTierCatalogs = new Map<Provider, ModelChoice[]>();

export function ModelTierSettings() {
  const t = useText();
  const [saved, setSaved] = useState<TierTable | null>(() => cachedTierTable);
  const [table, setTable] = useState<TierTable | null>(() => cachedTierTable);
  const [claude, setClaude] = useState<ModelChoice[] | null>(
    () => cachedTierCatalogs.get("claude") ?? null,
  );
  const [codex, setCodex] = useState<ModelChoice[] | null>(
    () => cachedTierCatalogs.get("codex") ?? null,
  );
  const [gemini, setGemini] = useState<ModelChoice[] | null>(
    () => cachedTierCatalogs.get("gemini") ?? null,
  );
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [preset, setPreset] = useState(DEFAULT_TIER_PRESET);
  const [list, setList] = useState<TierPresetList>(onlyDefault);
  const botCount = useBots().length;
  const usable = nativeWorkspace && !remoteWorkspace;
  function open(id: string) {
    setPreset(id);
    void call("model_tiers", { operation: "get", preset: id })
      .then((next) => {
        if (id === DEFAULT_TIER_PRESET) cachedTierTable = next;
        setSaved(next);
        setTable(next);
      })
      .catch((e) => setError(errorMessage(e, "모델 등급표를 불러오지 못했어요.")));
  }
  async function change(request: Record<string, unknown>, id?: string) {
    setSaving(true);
    setError("");
    let done = false;
    await attempt(
      async () => {
        const next = await call("tier_presets", { ...request, id: request.id ?? id });
        setList(next);
        done = true;
      },
      (e) => setError(errorMessage(e, "프리셋을 바꾸지 못했어요.")),
      () => setSaving(false),
    );
    return done;
  }
  async function changePreset(request: PresetChange) {
    const id = request.operation === "create" ? crypto.randomUUID() : request.id;
    if (!(await change(request, id))) return false;
    open(request.operation === "remove" ? DEFAULT_TIER_PRESET : id);
    return true;
  }
  useEffect(() => {
    if (!usable) return;
    void call("tier_presets", { operation: "list" })
      .then(setList)
      .catch(() => setList(onlyDefault));
    void call("model_tiers", { operation: "get" })
      .then((next) => {
        cachedTierTable = next;
        setSaved(next);
        setTable(next);
      })
      .catch((e) => setError(errorMessage(e, "모델 등급표를 불러오지 못했어요.")));
    void call("model_catalog", { provider: "claude" })
      .then((list) => {
        cachedTierCatalogs.set("claude", list);
        setClaude(list);
      })
      .catch(() => setClaude((prev) => prev ?? []));
    void call("model_catalog", { provider: "codex" })
      .then((list) => {
        cachedTierCatalogs.set("codex", list);
        setCodex(list);
      })
      .catch(() => setCodex((prev) => prev ?? []));
    void call("model_catalog", { provider: "gemini" })
      .then((list) => {
        cachedTierCatalogs.set("gemini", list);
        setGemini(list);
      })
      .catch(() => setGemini((prev) => prev ?? []));
  }, [usable]);
  const claudeOptions = useMemo(() => families(claude, t), [claude, t]);
  const geminiOptions = useMemo(
    () => [
      { value: "", label: "기본 모델" },
      ...(gemini ?? []).map((m) => ({ value: m.id, label: m.name || m.id })),
    ],
    [gemini],
  );
  const codexOptions = useMemo(
    () => [
      { value: "", label: "기본 모델" },
      ...(codex ?? []).map((m) => ({ value: m.id, label: m.name || m.id })),
    ],
    [codex],
  );
  const changed = !same(saved, table);
  async function save() {
    const operation = same(table, defaultTiers) ? "reset" : "save";
    setSaving(true);
    setError("");
    await attempt(
      async () => {
        const next = await call("model_tiers", { operation, input: table, preset });
        if (preset === DEFAULT_TIER_PRESET) cachedTierTable = next;
        setSaved(next);
        setTable(next);
        notify(
          "저장했어요. 다음 답과 새로 맡기는 일부터 적용돼요. 진행 중인 일은 원래 모델로 끝내요.",
        );
      },
      (e) => {
        setError(errorMessage(e, "모델 등급표를 저장하지 못했어요."));
      },
      () => {
        setSaving(false);
      },
    );
  }
  function changeRunner(tier: TierKey, preferred: string) {
    if (!table || (preferred !== "" && !isProvider(preferred))) return;
    setTable({ ...table, [tier]: { ...table[tier], preferred } });
  }
  function changeCell(
    tier: TierKey,
    provider: Provider,
    key: "model" | "effort" | "fallback",
    value: string,
  ) {
    if (!table) return;
    setTable({
      ...table,
      [tier]: { ...table[tier], [provider]: { ...table[tier][provider], [key]: value } },
    });
  }
  if (!usable) return null;
  const withCurrent = (options: { value: string; label: string }[], value: string) =>
    options.some((o) => o.value === value)
      ? options
      : [...options, { value, label: modelLabel(value, t) }];
  return (
    <>
      <section className="settings-section model-tier-settings" aria-label="모델 등급표">
        <div className="settings-group-head">
          <div className="settings-head-group">
            <h3>작업 등급별 모델 배정 (모델 등급표)</h3>
            <p className="settings-hint">
              등급별 우선 AI를 고르면 역할마다 다른 AI를 섞어 쓸 수 있고, 한도에 걸리면 같은 등급
              행의 다른 연결된 AI로 자동 전환돼요. 저장하면 새로 맡기는 일부터 적용돼요(봇 대화는
              다음 답부터).
            </p>
          </div>
        </div>
        <ErrorLine>{error}</ErrorLine>
        <div className="settings-card overflow-hidden">
          <TierPresetBar
            list={list}
            preset={preset}
            bots={botCount}
            busy={saving}
            locked={changed}
            onPick={open}
            onChange={changePreset}
          />
          {!table ? (
            <output className="settings-hint flex min-h-[360px] items-center p-4" aria-busy="true">
              불러오는 중…
            </output>
          ) : (
            <table className="model-tier-table" aria-label="등급별 모델">
              <thead>
                <tr className="model-tier-head">
                  <th scope="col">등급</th>
                  <th scope="col">우선 AI</th>
                  <th scope="col">Claude Code</th>
                  <th scope="col">Codex</th>
                  <th scope="col">Gemini</th>
                </tr>
              </thead>
              <tbody>
                {tiers(t).map((tier) => {
                  const row = table[tier.key];
                  return (
                    <tr key={tier.key} className="model-tier-row">
                      <td className="model-tier-name">
                        <strong>{tier.label}</strong>
                        <small>{tier.use}</small>
                      </td>
                      <td className="model-tier-cell">
                        <Select
                          compact
                          label={`${tier.label} 우선 AI`}
                          value={row.preferred || PROVIDERS[0]}
                          disabled={saving}
                          onValueChange={(v) => changeRunner(tier.key, v)}
                          options={runnerOptions}
                        />
                      </td>
                      <td className="model-tier-cell">
                        <Select
                          compact
                          label={`${tier.label} Claude 모델`}
                          disabled={saving}
                          value={row.claude.model}
                          onValueChange={(v) => changeCell(tier.key, "claude", "model", v)}
                          options={withCurrent(claudeOptions, row.claude.model)}
                        />
                        <Select
                          compact
                          label={`${tier.label} Claude 에포트`}
                          disabled={saving}
                          value={row.claude.effort}
                          onValueChange={(v) => changeCell(tier.key, "claude", "effort", v)}
                          options={effortOptions(CLAUDE_EFFORTS)}
                        />
                        {row.claude.fallback !== undefined && (
                          <small className="model-tier-fallback">
                            없거나 한도면 →{" "}
                            <Select
                              compact
                              label={`${tier.label} 대체 모델`}
                              disabled={saving}
                              value={row.claude.fallback}
                              onValueChange={(v) => changeCell(tier.key, "claude", "fallback", v)}
                              options={withCurrent(claudeOptions, row.claude.fallback)}
                            />
                          </small>
                        )}
                      </td>
                      <td className="model-tier-cell">
                        <Select
                          compact
                          label={`${tier.label} Codex 모델`}
                          disabled={saving}
                          value={row.codex.model}
                          onValueChange={(v) => changeCell(tier.key, "codex", "model", v)}
                          options={withCurrent(codexOptions, row.codex.model)}
                        />
                        <Select
                          compact
                          label={`${tier.label} Codex 에포트`}
                          disabled={saving}
                          value={row.codex.effort}
                          onValueChange={(v) => changeCell(tier.key, "codex", "effort", v)}
                          options={effortOptions(CODEX_EFFORTS)}
                        />
                      </td>
                      <td className="model-tier-cell">
                        <Select
                          compact
                          label={`${tier.label} Gemini 모델`}
                          disabled={saving}
                          value={row.gemini.model}
                          onValueChange={(v) => changeCell(tier.key, "gemini", "model", v)}
                          options={withCurrent(geminiOptions, row.gemini.model)}
                        />
                        <Select
                          compact
                          label={`${tier.label} Gemini 에포트`}
                          disabled={saving}
                          value={row.gemini.effort}
                          onValueChange={(v) => changeCell(tier.key, "gemini", "effort", v)}
                          options={effortOptions(CODEX_EFFORTS)}
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
          <div className="flex flex-wrap items-center justify-end gap-2 rounded-b-xl border-t border-border bg-secondary/35 px-4 py-[11px]">
            {changed && <span className="settings-hint mr-auto">저장하지 않은 변경이 있어요</span>}
            {changed && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={saving}
                onClick={() => setTable(saved)}
              >
                변경 취소
              </Button>
            )}
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={saving || !table}
              onClick={() => setTable(defaultTiers)}
            >
              기본값으로 되돌리기
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={saving || !changed}
              onClick={() => void save()}
            >
              저장
            </Button>
          </div>
        </div>
      </section>
      <BotTierPresets
        list={list}
        busy={saving}
        onAssign={(bots, id) => void change({ operation: "assign", bots, preset: id })}
      />
    </>
  );
}
