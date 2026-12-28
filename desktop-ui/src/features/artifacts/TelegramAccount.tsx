import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useDisplayLanguage, useText } from "@/features/organizations/language";
import { attempt } from "@/lib/attempt";
import { invoke } from "@tauri-apps/api/core";
import { useState } from "react";
import { notificationDeclarations } from "#notification-declarations";
import { bindConnector } from "../organizations/connector-policy";
import { saveAccount } from "../organizations/policy";
import { updateDirectory } from "../organizations/store";
import type { Artifact } from "./author";
type Ticket = {
  id: string;
  stage: "code" | "password" | "consent" | "ready";
  label: string;
  choices: { peer: string; title: string }[];
};
export function TelegramAccount({
  item,
  organization,
  onConnected,
}: { item: Artifact; organization: string; onConnected?: () => void }) {
  const t = useText();
  const config = notificationDeclarations.telegram;
  const service = config.names[useDisplayLanguage()];
  const [label, setLabel] = useState(config.names.en);
  const [apiId, setApiId] = useState("");
  const [apiHash, setApiHash] = useState("");
  const [phone, setPhone] = useState("");
  const [value, setValue] = useState("");
  const [ticket, setTicket] = useState<Ticket | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [direct, setDirect] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  async function command(action: Record<string, unknown>) {
    if (busy) return;
    setBusy(true);
    setNotice("");
    await attempt(
      async () => {
        const origin = config.origins[0];
        if (!origin) throw new Error(t("Missing account origin.", "계정 주소가 없어요."));
        const result = await invoke<Ticket | null>("telegram_account", {
          organization,
          connector: item.id,
          action,
        });
        if (result?.stage === "ready") {
          await updateDirectory((s) =>
            bindConnector(
              saveAccount(s, {
                id: result.id,
                owner: organization,
                scope: [organization],
                label: result.label,
                service: config.inboxService,
                kind: "session",
              }),
              {
                org: organization,
                connectorId: item.id,
                origin,
              },
              config.inboxService,
              result.id,
            ),
          );
          setNotice(t("{service} account connected.", "{service} 계정을 연결했어요.", { service }));
          setTicket(null);
          setSelected([]);
          setDirect(false);
          onConnected?.();
        } else setTicket(result);
        setApiHash("");
        setPhone("");
        setValue("");
      },
      async (e) => {
        setNotice(String(e));
      },
      async () => {
        setBusy(false);
      },
    );
  }
  return (
    <section
      aria-label={t("{service} authentication", "{service} 인증", { service })}
      className="flex flex-col items-start justify-items-start gap-3"
    >
      {!ticket ? (
        <>
          <Label className="flex w-full flex-col gap-1.5 text-[13px] font-medium">
            {t("{service} account name", "{service} 계정 이름", { service })}{" "}
            <Input value={label} onChange={(e) => setLabel(e.target.value)} />
          </Label>
          <Label className="flex w-full flex-col gap-1.5 text-[13px] font-medium">
            {t("{service} API ID", "{service} API ID", { service })}{" "}
            <Input inputMode="numeric" value={apiId} onChange={(e) => setApiId(e.target.value)} />
          </Label>
          <Label className="flex w-full flex-col gap-1.5 text-[13px] font-medium">
            {t("{service} API hash", "{service} API 해시", { service })}{" "}
            <Input
              type="password"
              autoComplete="off"
              value={apiHash}
              onChange={(e) => setApiHash(e.target.value)}
            />
          </Label>
          <Label className="flex w-full flex-col gap-1.5 text-[13px] font-medium">
            {t("Phone number", "전화번호")}{" "}
            <Input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} />
          </Label>
          <Button
            disabled={busy || !label.trim() || !apiHash || !apiId || !phone}
            onClick={() =>
              void command({ kind: "begin", label, apiId: Number(apiId), apiHash, phone })
            }
          >
            {t("Request verification code", "인증 코드 요청")}
          </Button>
        </>
      ) : (
        <>
          {ticket.stage === "consent" ? (
            <>
              <Checkbox checked={direct} onChange={setDirect}>
                {t("Include direct messages and mentions", "개인 메시지와 멘션 포함")}
              </Checkbox>
              {ticket.choices.map((c) => (
                <Checkbox
                  key={c.peer}
                  checked={selected.includes(c.peer)}
                  onChange={(checked) =>
                    setSelected(
                      checked ? [...selected, c.peer] : selected.filter((p) => p !== c.peer),
                    )
                  }
                >
                  {c.title}
                </Checkbox>
              ))}
              <Button
                disabled={busy || (!direct && !selected.length)}
                onClick={() =>
                  void command({ kind: "consent", id: ticket.id, direct, peers: selected })
                }
              >
                {t("Save {service} connection", "{service} 연결 저장", { service })}
              </Button>
            </>
          ) : (
            <>
              <Label className="flex w-full flex-col gap-1.5 text-[13px] font-medium">
                {ticket.stage === "password"
                  ? t("{service} password", "{service} 비밀번호", { service })
                  : t("Verification code", "인증 코드")}{" "}
                <Input
                  value={value}
                  type={ticket.stage === "password" ? "password" : "text"}
                  autoComplete={ticket.stage === "code" ? "one-time-code" : "off"}
                  onChange={(e) => setValue(e.target.value)}
                />
              </Label>
              <Button
                disabled={busy || !value}
                onClick={() => void command({ kind: "answer", id: ticket.id, value })}
              >
                {t("Continue sign-in", "로그인 계속")}
              </Button>
            </>
          )}
          <Button
            variant="ghost"
            disabled={busy}
            onClick={() => void command({ kind: "cancel", id: ticket.id })}
          >
            {t("Cancel {service} sign-in", "{service} 로그인 취소", { service })}
          </Button>
        </>
      )}
      {notice && <output className="text-[13px] text-muted-foreground">{notice}</output>}
    </section>
  );
}
