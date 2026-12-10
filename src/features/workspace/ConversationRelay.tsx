import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import { Button } from "../../components/ui/button";
import { Label } from "../../components/ui/label";
import { Select } from "../../components/ui/select";
import { Textarea } from "../../components/ui/textarea";
import { attempt } from "../../lib/attempt";
import { useJobUpdates } from "../jobs/useJobUpdates";
import type { RunnerId } from "../onboarding/model";
import { visibleResource } from "../organizations/preferences";
import { usePrivacy } from "../organizations/preferences-store";
import { mutate, query } from "./api";
type Destination = {
  id: string;
  title: string;
  spaceName: string;
  org: string;
  bot: string | null;
};
type Receipt = { request: string; target: string; action: string; state: string; title: string };
type Props = {
  id: string;
  ko: boolean;
  runner: RunnerId;
  model: string;
  effort: string;
  onResult: () => Promise<void>;
};
export function ConversationRelay({ id, ko, runner, model, effort, onResult }: Props) {
  const t = (en: string, kr: string) => (ko ? kr : en);
  const privacy = usePrivacy();
  const [choices, setChoices] = useState<Destination[]>([]);
  const [receipts, setReceipts] = useState<Receipt[]>([]);
  const [target, setTarget] = useState("");
  const [instruction, setInstruction] = useState("");
  const [busy, setBusy] = useState(false);
  const guard = useRef(false);
  const [error, setError] = useState("");
  const destinations = choices.filter((c) => visibleResource(privacy, c.org, c.bot));
  async function refresh() {
    setReceipts(await query<Receipt[]>({ kind: "relayReceipts", id }));
  }
  useJobUpdates(() => {
    void refresh().catch((e) => setError(String(e)));
  });
  useEffect(() => {
    let active = true;
    void Promise.all([
      query<Destination[]>({ kind: "relayTargets", id }),
      query<Receipt[]>({ kind: "relayReceipts", id }),
    ])
      .then(([targets, history]) => {
        if (active) {
          setChoices(targets);
          setReceipts(history);
        }
      })
      .catch((e) => {
        if (active) setError(String(e));
      });
    return () => {
      active = false;
    };
  }, [id]);
  async function send(action: "forward" | "ask" | "notify") {
    if (guard.current || !instruction.trim() || !destinations.some((c) => c.id === target)) return;
    guard.current = true;
    setBusy(true);
    setError("");
    await attempt(
      async () => {
        await mutate({
          kind: "relayMessage",
          source: id,
          target,
          instruction,
          action,
          request: crypto.randomUUID(),
          options: { runner, model, effort: effort || null },
        });
        setInstruction("");
        await refresh();
        if (action !== "notify") await invoke("workspace_drain", { id: target });
        await Promise.all([refresh(), onResult()]);
      },
      async (e) => {
        setError(String(e));
      },
      async () => {
        guard.current = false;
        setBusy(false);
      },
    );
  }
  return (
    <section aria-label={t("Conversation delivery", "대화 간 전달")}>
      <Label>
        {t("Recipient conversation", "받는 대화")}
        <Select value={target} onChange={(e) => setTarget(e.target.value)}>
          <option value="">{t("Choose conversation", "대화 선택")}</option>
          {destinations.map((c) => (
            <option key={c.id} value={c.id}>
              {c.spaceName} · {c.title}
            </option>
          ))}
        </Select>
      </Label>
      <Label>
        {t("Instruction or question", "전달할 요청 또는 질문")}
        <Textarea value={instruction} onChange={(e) => setInstruction(e.target.value)} />
      </Label>
      {(["forward", "ask", "notify"] as const).map((action, i) => (
        <Button
          key={action}
          disabled={busy || !target || !instruction.trim()}
          onClick={() => void send(action)}
        >
          {
            [
              t("Forward latest reply", "마지막 답 전달"),
              t("Ask conversation", "다른 대화에 묻기"),
              t("Notify conversation", "다른 대화에 알리기"),
            ][i]
          }
        </Button>
      ))}
      {busy && <output>{t("Delivering…", "전달 중…")}</output>}
      <ol aria-live="polite">
        {receipts
          .filter((r) => destinations.some((c) => c.id === r.target))
          .map((r) => (
            <li key={r.request}>
              {r.title} · {r.state === "done" ? t("Delivered", "전달 완료") : r.state}
            </li>
          ))}
      </ol>
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
