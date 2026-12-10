import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useState } from "react";
import addon from "../../../addons/text-editor/artifact.json";
import view from "../../../addons/text-editor/panels/edit.json";
import manifest from "../../../integrations/gemini-polish/artifact.json";
import { Button } from "../../components/ui/button";
import { Label } from "../../components/ui/label";
import { Select } from "../../components/ui/select";
import { Textarea } from "../../components/ui/textarea";
import { attempt } from "../../lib/attempt";
import type { Artifact, Manifest } from "../artifacts/author";
import { library } from "../artifacts/client";
import { reviewedAddon } from "../artifacts/reviewed";
import { ConnectorKeySettings } from "../organizations/ConnectorKeySettings";
import { selectConnectorKey } from "../organizations/connector-keys";
import { useDirectory } from "../organizations/store";

export const isTextEditor = reviewedAddon(addon, { "panels/edit.json": view });
const isGemini = reviewedAddon(manifest, {});
type Result = { text: string; model: string; tokens: number | null };
type Draft = { text: string; humanize: boolean; result: Result | null };
type Ticket = {
  source: Artifact;
  account: string;
  label: string;
  text: string;
  humanize: boolean;
  id: string;
};
const keep = new Map<string, Draft>();
const empty: Draft = { text: "", humanize: false, result: null };
function Editor({ org, ko }: { org: string; ko: boolean }) {
  const { directory } = useDirectory();
  const t = (en: string, kr: string) => (ko ? kr : en);
  const [source, setSource] = useState<Artifact | null>(null);
  const [draft, change] = useState<Draft>(() => keep.get(org) ?? empty);
  const [ticket, review] = useState<Ticket | null>(null);
  const [busy, block] = useState(false);
  const [error, fail] = useState("");
  const refresh = useCallback(async () => {
    setSource((await library.list({ organization: org })).find(isGemini) ?? null);
  }, [org]);
  useEffect(() => {
    void refresh().catch((e) => fail(String(e)));
  }, [refresh]);
  const update = (v: Partial<Draft>) => {
    const next = { ...draft, ...v };
    keep.set(org, next);
    change(next);
  };
  async function run(work: () => Promise<void>) {
    block(true);
    fail("");
    await attempt(
      async () => {
        await work();
      },
      async (e) => {
        fail(String(e));
      },
      async () => {
        block(false);
      },
    );
  }
  async function prepare() {
    if (!source) return;
    const key = await selectConnectorKey(source.id, org, manifest.baseUrl, true);
    if (key.kind !== "ready")
      throw Error(
        t(
          "Bind an available Gemini account to this connector.",
          "사용할 Gemini 계정을 커넥터에 연결하세요.",
        ),
      );
    review({
      source,
      account: key.id,
      label: directory?.accounts.find((a) => a.id === key.id)?.label ?? key.id,
      text: draft.text,
      humanize: draft.humanize,
      id: crypto.randomUUID(),
    });
  }
  async function submit() {
    if (!ticket) return;
    const key = await selectConnectorKey(ticket.source.id, org, manifest.baseUrl, true);
    if (key.kind !== "ready" || key.id !== ticket.account)
      throw Error(
        t("The account changed. Review the edit again.", "계정이 변경됐어요. 다시 검토하세요."),
      );
    review(null);
    const result = await invoke<Result>("run_artifact_action", {
      call: {
        id: ticket.source.id,
        revision: ticket.source.revision,
        context: { organization: org },
        account: ticket.account,
        mode: "ask",
        confirmed: true,
        action: "polish",
        requestId: ticket.id,
        body: { text: ticket.text, humanize: ticket.humanize },
      },
    });
    update({ result });
  }
  return (
    <section>
      {!source ? (
        <Button
          disabled={busy}
          onClick={() =>
            void run(async () => {
              await library.install(
                {
                  origin: `local:gemini-text/${org}`,
                  commit: null,
                  bundle: { manifest: manifest as Manifest, files: {} },
                },
                { organization: org },
              );
              await refresh();
            })
          }
        >
          {t("Add Gemini editor connector", "Gemini 윤문 커넥터 추가")}
        </Button>
      ) : (
        <ConnectorKeySettings
          organization={org}
          connectorId={source.id}
          origin={manifest.baseUrl}
        />
      )}
      <Label>
        {t("Original text", "윤문 원문")}
        <Textarea
          value={draft.text}
          maxLength={5000}
          disabled={busy || !!ticket}
          onChange={(e) => update({ text: e.currentTarget.value })}
        />
      </Label>
      <Label>
        <input
          type="checkbox"
          name="humanize"
          checked={draft.humanize}
          disabled={busy || !!ticket}
          onChange={(e) => update({ humanize: e.currentTarget.checked })}
        />
        {t("Humanize Korean prose", "휴머나이저")}
      </Label>
      {!ticket ? (
        <Button disabled={!source || busy || !draft.text.trim()} onClick={() => void run(prepare)}>
          {t("Review edit", "윤문 요청 검토")}
        </Button>
      ) : (
        <section aria-label={t("Edit review", "윤문 검토")}>
          <p>
            {ticket.label} · gemini-3.8-flash · {ticket.text.length} {t("characters", "자")}
          </p>
          <p>{ticket.text}</p>
          <Button disabled={busy} onClick={() => void run(submit)}>
            {t("Send to Gemini", "Gemini로 전송")}
          </Button>
          <Button variant="outline" disabled={busy} onClick={() => review(null)}>
            {t("Cancel edit", "전송 취소")}
          </Button>
        </section>
      )}
      {draft.result && (
        <>
          <Label>
            {t("Edited text", "윤문 결과")}
            <Textarea
              value={draft.result.text}
              onChange={(e) => {
                if (draft.result)
                  update({ result: { ...draft.result, text: e.currentTarget.value } });
              }}
            />
          </Label>
          <p>
            {draft.result.model}
            {draft.result.tokens !== null && ` · ${draft.result.tokens} tokens`}
          </p>
          <Button
            variant="outline"
            onClick={() =>
              void run(async () => {
                await navigator.clipboard.writeText(draft.result?.text ?? "");
              })
            }
          >
            {t("Copy edited text", "결과 복사")}
          </Button>
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
export function PolishPanel() {
  const { directory } = useDirectory();
  const [selected, set] = useState("");
  const ko = document.documentElement.lang === "ko";
  const org = directory?.organizations.find((o) => o.id === (selected || directory.current))?.id;
  return (
    <>
      <Label>
        {ko ? "윤문 조직" : "Editing organization"}
        <Select value={org ?? ""} onChange={(e) => set(e.currentTarget.value)}>
          <option value="">{ko ? "조직 선택" : "Select an organization"}</option>
          {directory?.organizations.map((o) => (
            <option key={o.id} value={o.id}>
              {o.name}
            </option>
          ))}
        </Select>
      </Label>
      {org && <Editor key={org} org={org} ko={ko} />}
    </>
  );
}
