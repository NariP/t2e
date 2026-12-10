import { attempt } from "@/lib/attempt";
import { errorMessage } from "@/lib/error-text";
import { TIERS, type TierKey, type TierTable, modelLabel } from "@/lib/model-tiers";
import type { Provider } from "@/lib/providers";
import { type ModelChoice, call, nativeWorkspace, remoteWorkspace } from "@/lib/workspace";
import { useEffect, useMemo, useState } from "react";
import { Button } from "./ui/button";
import { Select } from "./ui/select";

const CLAUDE_EFFORTS = ["", "low", "medium", "high", "xhigh", "max"];
const CODEX_EFFORTS = ["low", "medium", "high", "xhigh"];
const effortOptions = (list: string[]) => list.map((v) => ({ value: v, label: v || "기본" }));
function families(models: ModelChoice[] | null) {
  const seen = new Set<string>(["opus", "sonnet", "haiku"]);
  for (const m of models ?? []) {
    const f = /^claude-([a-z]+)-/.exec(m.id)?.[1];
    if (f) seen.add(f);
  }
  return [...seen].map((f) => ({ value: f, label: modelLabel(f) }));
}

export function ModelTierSettings() {
  const [table, setTable] = useState<TierTable | null>(null);
  const [claude, setClaude] = useState<ModelChoice[] | null>(null);
  const [codex, setCodex] = useState<ModelChoice[] | null>(null);
  const [gemini, setGemini] = useState<ModelChoice[] | null>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const usable = nativeWorkspace && !remoteWorkspace;
  useEffect(() => {
    if (!usable) return;
    void call<TierTable>("model_tiers", { operation: "get" })
      .then(setTable)
      .catch((e) => setError(errorMessage(e, "모델 등급표를 저장하지 못했어요.")));
    void call<ModelChoice[]>("model_catalog", { provider: "claude" })
      .then(setClaude)
      .catch(() => setClaude([]));
    void call<ModelChoice[]>("model_catalog", { provider: "codex" })
      .then(setCodex)
      .catch(() => setCodex([]));
    void call<ModelChoice[]>("model_catalog", { provider: "gemini" })
      .then(setGemini)
      .catch(() => setGemini([]));
  }, [usable]);
  const claudeOptions = useMemo(() => families(claude), [claude]);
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
  async function save(next: TierTable, operation = "save") {
    setSaving(true);
    setError("");
    await attempt(
      async () => {
        setTable(await call<TierTable>("model_tiers", { operation, input: next }));
      },
      (e) => {
        setError(errorMessage(e, "모델 등급표를 저장하지 못했어요."));
      },
      () => {
        setSaving(false);
      },
    );
  }
  function change(
    tier: TierKey,
    provider: Provider,
    key: "model" | "effort" | "fallback",
    value: string,
  ) {
    if (!table) return;
    const next = {
      ...table,
      [tier]: { ...table[tier], [provider]: { ...table[tier][provider], [key]: value } },
    };
    setTable(next);
    void save(next);
  }
  if (!usable) return null;
  const withCurrent = (options: { value: string; label: string }[], value: string) =>
    options.some((o) => o.value === value)
      ? options
      : [...options, { value, label: modelLabel(value) }];
  return (
    <section className="settings-section model-tier-settings" aria-label="봇 일 등급">
      <h3>봇 일 등급</h3>
      <p className="settings-hint">
        평소엔 손댈 필요 없어요. 봇이 일마다 등급을 고르고, 모델은 이 표가 정해요. 바꾸면 새로
        맡기는 일부터 적용돼요(봇 대화는 다음 답부터).
      </p>
      {error && (
        <p role="alert" className="workspace-error">
          {error}
        </p>
      )}
      {!table ? (
        <output className="settings-hint">불러오는 중…</output>
      ) : (
        <table className="model-tier-table" aria-label="등급별 모델">
          <thead>
            <tr className="model-tier-head">
              <th scope="col">등급</th>
              <th scope="col">Claude Code</th>
              <th scope="col">Codex</th>
              <th scope="col">Gemini</th>
            </tr>
          </thead>
          <tbody>
            {TIERS.map((t) => {
              const row = table[t.key];
              return (
                <tr key={t.key} className="model-tier-row">
                  <td className="model-tier-name">
                    <strong>{t.label}</strong>
                    <small>{t.use}</small>
                  </td>
                  <td className="model-tier-cell">
                    <Select
                      compact
                      label={`${t.label} Claude 모델`}
                      disabled={saving}
                      value={row.claude.model}
                      onValueChange={(v) => change(t.key, "claude", "model", v)}
                      options={withCurrent(claudeOptions, row.claude.model)}
                    />
                    <Select
                      compact
                      label={`${t.label} Claude 에포트`}
                      disabled={saving}
                      value={row.claude.effort}
                      onValueChange={(v) => change(t.key, "claude", "effort", v)}
                      options={effortOptions(CLAUDE_EFFORTS)}
                    />
                    {row.claude.fallback !== undefined && (
                      <small className="model-tier-fallback">
                        없거나 한도면 →{" "}
                        <Select
                          compact
                          label={`${t.label} 대체 모델`}
                          disabled={saving}
                          value={row.claude.fallback}
                          onValueChange={(v) => change(t.key, "claude", "fallback", v)}
                          options={withCurrent(claudeOptions, row.claude.fallback)}
                        />
                      </small>
                    )}
                  </td>
                  <td className="model-tier-cell">
                    <Select
                      compact
                      label={`${t.label} Codex 모델`}
                      disabled={saving}
                      value={row.codex.model}
                      onValueChange={(v) => change(t.key, "codex", "model", v)}
                      options={withCurrent(codexOptions, row.codex.model)}
                    />
                    <Select
                      compact
                      label={`${t.label} Codex 에포트`}
                      disabled={saving}
                      value={row.codex.effort}
                      onValueChange={(v) => change(t.key, "codex", "effort", v)}
                      options={effortOptions(CODEX_EFFORTS)}
                    />
                  </td>
                  <td className="model-tier-cell">
                    <Select
                      compact
                      label={`${t.label} Gemini 모델`}
                      disabled={saving}
                      value={row.gemini.model}
                      onValueChange={(v) => change(t.key, "gemini", "model", v)}
                      options={withCurrent(geminiOptions, row.gemini.model)}
                    />
                    <Select
                      compact
                      label={`${t.label} Gemini 에포트`}
                      disabled={saving}
                      value={row.gemini.effort}
                      onValueChange={(v) => change(t.key, "gemini", "effort", v)}
                      options={effortOptions(CODEX_EFFORTS)}
                    />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      <div className="model-tier-actions">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={saving || !table}
          onClick={() => {
            if (table) void save(table, "reset");
          }}
        >
          기본값으로 되돌리기
        </Button>
      </div>
    </section>
  );
}
