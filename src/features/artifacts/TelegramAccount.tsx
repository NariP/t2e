import { invoke } from "@tauri-apps/api/core";
import { useState } from "react";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import { attempt } from "../../lib/attempt";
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
export function TelegramAccount({ item, organization }: { item: Artifact; organization: string }) {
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
              { organization, connectorId: item.id, origin: "https://telegram.org" },
              "telegram",
              result.id,
            ),
          );
          setNotice("Telegram account connected.");
          setTicket(null);
          setSelected([]);
          setDirect(false);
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
    <section aria-label="Telegram authentication">
      {!ticket ? (
        <>
          <Label>
            Telegram account name <Input value={label} onChange={(e) => setLabel(e.target.value)} />
          </Label>
          <Label>
            Telegram API ID{" "}
            <Input inputMode="numeric" value={apiId} onChange={(e) => setApiId(e.target.value)} />
          </Label>
          <Label>
            Telegram API hash{" "}
            <Input
              type="password"
              autoComplete="off"
              value={apiHash}
              onChange={(e) => setApiHash(e.target.value)}
            />
          </Label>
          <Label>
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
              <Label>
                <Input
                  type="checkbox"
                  checked={direct}
                  onChange={(e) => setDirect(e.target.checked)}
                />{" "}
                Include direct messages and mentions
              </Label>
              {ticket.choices.map((c) => (
                <Label key={c.peer}>
                  <Input
                    type="checkbox"
                    checked={selected.includes(c.peer)}
                    onChange={(e) =>
                      setSelected(
                        e.target.checked
                          ? [...selected, c.peer]
                          : selected.filter((p) => p !== c.peer),
                      )
                    }
                  />{" "}
                  {c.title}
                </Label>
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
              <Label>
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
      {notice && <output>{notice}</output>}
    </section>
  );
}
