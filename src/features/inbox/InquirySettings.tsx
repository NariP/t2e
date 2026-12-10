import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { Button } from "../../components/ui/button";
import { Label } from "../../components/ui/label";
import { Select } from "../../components/ui/select";
import { attempt } from "../../lib/attempt";
import type { Artifact } from "../artifacts/author";
import { useDirectory } from "../organizations/store";

type Log = { source: string | null; runs: { notice: number; state: string; detail: string }[] };
type Source = { id: string; name: string; service: string; replyAction?: string; account?: string };
export function InquirySettings({
  org,
  addon,
  items,
  ko,
}: { org: string; addon: string; items: Artifact[]; ko: boolean }) {
  const t = (en: string, kr: string) => (ko ? kr : en);
  const { directory } = useDirectory();
  const [sources, setSources] = useState<Source[]>([]);
  const [source, setSource] = useState("");
  const [lookup, setLookup] = useState("");
  const [account, setAccount] = useState("");
  const [log, setLog] = useState<Log | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const status = () =>
    invoke<Log>("inbox_automation", { request: { op: "status", organization: org, addon } });
  useEffect(() => {
    let live = true;
    Promise.all([
      invoke<Source[]>("inbox_action", { request: { kind: "sources", organization: org } }),
      invoke<Log>("inbox_automation", { request: { op: "status", organization: org, addon } }),
    ])
      .then(([rows, state]) => {
        if (live) {
          setSources(rows);
          setLog(state);
        }
      })
      .catch((e) => {
        if (live) setError(String(e));
      });
    return () => {
      live = false;
    };
  }, [org, addon]);
  const service = directory?.connectorBindings?.find(
    (b) => b.organization === org && b.connectorId === lookup,
  )?.service;
  const accounts =
    directory?.accounts.filter(
      (a) => a.service === service && a.scope.includes(org) && !a.archived && !a.needsReconnect,
    ) ?? [];
  async function update(enable: boolean) {
    setBusy(true);
    setError("");
    await attempt(
      async () => {
        await invoke("inbox_automation", {
          request: enable
            ? { op: "enable", organization: org, addon, source, lookup, account }
            : { op: "disable", organization: org, addon },
        });
        setLog(await status());
      },
      (e) => setError(String(e)),
      () => setBusy(false),
    );
  }
  return (
    <section>
      <h3>{t("Inquiry replies", "문의 자동 답장")}</h3>
      <Label>
        {t("Inquiry source", "문의 소스")}
        <Select value={source} onChange={(e) => setSource(e.target.value)}>
          <option value="">{t("Select source", "소스 선택")}</option>
          {sources
            .filter((s) => s.service === "slack" && s.replyAction && s.account)
            .map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
        </Select>
      </Label>
      <Label>
        {t("Read-only connector", "읽기 전용 커넥터")}
        <Select
          value={lookup}
          onChange={(e) => {
            setLookup(e.target.value);
            setAccount("");
          }}
        >
          <option value="">{t("Select connector", "커넥터 선택")}</option>
          {items
            .filter((i) => i.bundle.manifest.provider === "recordLookup")
            .map((i) => (
              <option key={i.id} value={i.id}>
                {i.bundle.manifest.name}
              </option>
            ))}
        </Select>
      </Label>
      <Label>
        {t("Lookup account", "조회 계정")}
        <Select value={account} onChange={(e) => setAccount(e.target.value)}>
          <option value="">{t("Select account", "계정 선택")}</option>
          {accounts.map((a) => (
            <option key={a.id} value={a.id}>
              {a.label}
            </option>
          ))}
        </Select>
      </Label>
      <p>
        {t(
          "Automatically send the configured reply field to new matching inquiries in this Slack source.",
          "이 Slack 소스에 도착한 새 문의가 조건에 맞으면 지정한 응답 필드로 자동 답장해요.",
        )}
      </p>
      <Button disabled={busy || !source || !lookup || !account} onClick={() => void update(true)}>
        {t("Enable automatic replies", "자동 답장 켜기")}
      </Button>
      {log?.source && (
        <>
          <output>{t("Replies enabled", "자동 답장 사용 중")}</output>
          <Button disabled={busy} onClick={() => void update(false)}>
            {t("Disable replies", "자동 답장 끄기")}
          </Button>
        </>
      )}
      {error && <p role="alert">{error}</p>}
      <ul>
        {log?.runs.map((r) => (
          <li key={r.notice}>
            {r.notice} · {r.state} {r.detail}
          </li>
        ))}
      </ul>
    </section>
  );
}
