import { invoke } from "@tauri-apps/api/core";
import { useRef, useState } from "react";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import { attempt } from "../../lib/attempt";
import { bindConnector } from "../organizations/connector-policy";
import { saveAccount } from "../organizations/policy";
import { updateDirectory } from "../organizations/store";
import type { Artifact } from "./author";
export function MixpanelAccount({ item, organization }: { item: Artifact; organization: string }) {
  const user = useRef<HTMLInputElement>(null);
  const secret = useRef<HTMLInputElement>(null);
  const lock = useRef(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  async function save() {
    if (lock.current) return;
    const username = user.current?.value.trim();
    const password = secret.current?.value;
    const origin = item.bundle.manifest.baseUrl;
    if (!username || username.includes(":") || !password || !origin) {
      setNotice("Enter your Mixpanel service username and secret.");
      return;
    }
    lock.current = true;
    setBusy(true);
    setNotice("");
    await attempt(
      async () => {
        const id = crypto.randomUUID();
        await invoke("store_key", { id, value: `${username}:${password}` });
        await updateDirectory((s) =>
          bindConnector(
            saveAccount(s, {
              id,
              secretRef: id,
              label: `Mixpanel · ${username}`,
              owner: organization,
              scope: [organization],
              service: "mixpanel",
              kind: "api-key",
            }),
            { connectorId: item.id, organization, origin },
            "mixpanel",
            id,
          ),
        );
        setNotice("Connected Mixpanel service account.");
      },
      async (e) => {
        setNotice(String(e));
      },
      async () => {
        lock.current = false;
        setBusy(false);
        if (secret.current) secret.current.value = "";
      },
    );
  }
  return (
    <div>
      <p>
        Authorize read access to {item.bundle.manifest.baseUrl} for {organization}.
      </p>
      <Label>
        Mixpanel service username <Input ref={user} autoComplete="off" />
      </Label>
      <Label>
        Mixpanel service secret <Input ref={secret} type="password" autoComplete="off" />
      </Label>
      <Button disabled={busy} onClick={() => void save()}>
        Save Mixpanel connection
      </Button>
      {notice && <output>{notice}</output>}
    </div>
  );
}
