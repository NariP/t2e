import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { attempt } from "@/lib/attempt";
import { invoke } from "@tauri-apps/api/core";
import { useState } from "react";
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
  const [label, setLabel] = useState("Telegram");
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
                service: "telegram",
                kind: "session",
              }),
              { org: organization, connectorId: item.id, origin: "https://telegram.org" },
              "telegram",
              result.id,
            ),
          );
          setNotice("Telegram account connected.");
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
      aria-label="Telegram authentication"
      className="flex flex-col items-start justify-items-start gap-3"
    >
      {!ticket ? (
        <>
          <Label className="flex w-full flex-col gap-1.5 text-[13px] font-medium">
            Telegram account name <Input value={label} onChange={(e) => setLabel(e.target.value)} />
          </Label>
          <Label className="flex w-full flex-col gap-1.5 text-[13px] font-medium">
            Telegram API ID{" "}
            <Input inputMode="numeric" value={apiId} onChange={(e) => setApiId(e.target.value)} />
          </Label>
          <Label className="flex w-full flex-col gap-1.5 text-[13px] font-medium">
            Telegram API hash{" "}
            <Input
              type="password"
              autoComplete="off"
              value={apiHash}
              onChange={(e) => setApiHash(e.target.value)}
            />
          </Label>
          <Label className="flex w-full flex-col gap-1.5 text-[13px] font-medium">
            Phone number{" "}
            <Input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} />
          </Label>
          <Button
            disabled={busy || !label.trim() || !apiHash || !apiId || !phone}
            onClick={() =>
              void command({ kind: "begin", label, apiId: Number(apiId), apiHash, phone })
            }
          >
            Request verification code
          </Button>
        </>
      ) : (
        <>
          {ticket.stage === "consent" ? (
            <>
              <Checkbox checked={direct} onChange={setDirect}>
                Include direct messages and mentions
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
                Save Telegram connection
              </Button>
            </>
          ) : (
            <>
              <Label className="flex w-full flex-col gap-1.5 text-[13px] font-medium">
                {ticket.stage === "password" ? "Telegram password" : "Verification code"}{" "}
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
                Continue sign-in
              </Button>
            </>
          )}
          <Button
            variant="ghost"
            disabled={busy}
            onClick={() => void command({ kind: "cancel", id: ticket.id })}
          >
            Cancel Telegram sign-in
          </Button>
        </>
      )}
      {notice && <output className="text-[13px] text-muted-foreground">{notice}</output>}
    </section>
  );
}
