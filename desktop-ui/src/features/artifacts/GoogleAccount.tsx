import { Button } from "@/components/ui/button";
import { ErrorLine } from "@/components/ui/error-line";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import { attempt } from "../attempt";
import { bindConnector } from "../organizations/connector-policy";
import { saveAccount } from "../organizations/policy";
import { updateDirectory } from "../organizations/store";
import type { Artifact } from "./author";

type Receipt = {
  id: string;
  label: string;
  organization: string;
  service: string;
  connector: string;
};
export function GoogleAccount({
  item,
  organization,
  onConnected,
}: { item: Artifact; organization: string; onConnected?: () => void }) {
  const [label, setLabel] = useState(item.bundle.manifest.name);
  const isMail = item.bundle.manifest.provider === "googleGmail";
  const [service, setService] = useState(isMail ? "gmail" : "calendarRead");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState<unknown>(null);
  const [session, setSession] = useState<string | null>(null);
  const [pending, setPending] = useState<Receipt[]>([]);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    let current = true;
    invoke<Receipt[]>("google_receipts", { organization, connector: item.id, finished: null }).then(
      (values) => {
        if (current) setPending(values);
      },
      (e) => {
        if (current) setError(e);
      },
    );
    return () => {
      current = false;
      mounted.current = false;
    };
  }, [organization, item.id]);
  async function finish(receipt: Receipt) {
    const origin = item.bundle.manifest.baseUrl;
    if (!origin || receipt.connector !== item.id || receipt.organization !== organization)
      throw Error("This sign-in belongs to another organization or connector.");
    await updateDirectory((s) => {
      const account = {
        id: receipt.id,
        owner: organization,
        scope: [organization],
        label: receipt.label,
        service: receipt.service,
        kind: "oauth" as const,
      };
      return bindConnector(
        saveAccount(s, account),
        { organization, connectorId: item.id, origin },
        receipt.service,
        receipt.id,
      );
    });
    const rest = await invoke<Receipt[]>("google_receipts", {
      organization,
      connector: item.id,
      finished: receipt.id,
    });
    if (mounted.current) {
      setPending(rest);
      setNotice(`Connected ${receipt.label}.`);
      onConnected?.();
    }
  }
  async function signIn() {
    const id = crypto.randomUUID();
    setError(null);
    setNotice("");
    setSession(id);
    await attempt(
      async () => {
        const receipt = await invoke<Receipt>("google_authorize", {
          session: id,
          organization,
          connector: item.id,
          label: label.trim(),
          service,
        });
        await finish(receipt);
      },
      async (e) => {
        if (mounted.current) setError(e);
      },
      async () => {
        if (mounted.current) setSession(null);
      },
    );
  }
  return (
    <section
      aria-label="Google account"
      className="flex flex-col items-start justify-items-start gap-3"
    >
      <Button
        variant="outline"
        disabled={!!session}
        onClick={() => {
          setError(null);
          void invoke<boolean>("google_import_client").then(
            (imported) => {
              if (imported) setNotice("Desktop OAuth client saved.");
            },
            (e) => setError(e),
          );
        }}
      >
        Import Google desktop client JSON
      </Button>
      <Label className="flex w-full flex-col gap-1.5 text-[13px] font-medium">
        Account name <Input value={label} onChange={(e) => setLabel(e.target.value)} />
      </Label>
      {!isMail && (
        <Label className="flex w-full flex-col gap-1.5 text-[13px] font-medium">
          Calendar permissions{" "}
          <Select
            label="Calendar permissions"
            value={service}
            onValueChange={setService}
            options={[
              { value: "calendarRead", label: "Read events" },
              { value: "calendarEdit", label: "Read and edit events" },
            ]}
          />
        </Label>
      )}
      <Button disabled={!label.trim() || !!session} onClick={() => void signIn()}>
        Sign in with Google
      </Button>
      {session && (
        <Button
          variant="ghost"
          onClick={() => void invoke("google_cancel", { session }).catch((e) => setError(e))}
        >
          Cancel sign-in
        </Button>
      )}
      {pending.map((receipt) => (
        <Button key={receipt.id} onClick={() => void finish(receipt).catch((e) => setError(e))}>
          Finish connecting {receipt.label}
        </Button>
      ))}
      {notice && <output className="text-[13px] text-muted-foreground">{notice}</output>}
      <ErrorLine
        error={error}
        failed={{
          ko: "Google 계정을 연결하지 못했어요. 잠시 후 다시 로그인해 주세요.",
          en: "Couldn't connect the Google account. Sign in again in a moment.",
        }}
      />
    </section>
  );
}
