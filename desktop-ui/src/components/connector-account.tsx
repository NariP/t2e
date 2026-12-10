import { useEffect, useState } from "react";
import { GoogleAccount } from "../../../src/features/artifacts/GoogleAccount";
import { TelegramAccount } from "../../../src/features/artifacts/TelegramAccount";
import { type Artifact, serviceBundle } from "../../../src/features/artifacts/author";
import { library } from "../../../src/features/artifacts/client";
import { attempt } from "../lib/attempt";
import { nativeWorkspace, remoteWorkspace } from "../lib/workspace";
import { Button } from "./ui/button";

type Service = "googleGmail" | "googleCalendar" | "telegram";

export function ConnectorAccount({
  org,
  service,
  onConnected,
}: {
  org: string;
  service: Service;
  onConnected?: () => void;
}) {
  const [item, setItem] = useState<Artifact>();
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const allowed = nativeWorkspace && !remoteWorkspace && !!org && org !== "all";
  useEffect(() => {
    if (!allowed) return;
    let live = true;
    library
      .list({ organization: org })
      .then((rows) => {
        if (live) setItem(rows.find((row) => row.bundle.manifest.provider === service));
      })
      .catch((e) => {
        if (live) setError(String(e));
      })
      .finally(() => {
        if (live) setBusy(false);
      });
    return () => {
      live = false;
    };
  }, [org, service, allowed]);

  if (!allowed) return <p>Mac 앱에서 연결할 조직을 선택해 주세요.</p>;
  if (item)
    return service === "telegram" ? (
      <TelegramAccount item={item} organization={org} />
    ) : (
      <GoogleAccount item={item} organization={org} onConnected={onConnected} />
    );
  async function add() {
    setBusy(true);
    setError("");
    await attempt(
      async () => {
        const bundle = serviceBundle(service);
        setItem(
          await library.install(
            { origin: `local:accounts/${org}/${service}`, commit: null, bundle },
            { organization: org },
          ),
        );
      },
      (e) => setError(String(e)),
      () => setBusy(false),
    );
  }
  return (
    <div>
      <Button disabled={busy} onClick={() => void add()}>
        {serviceBundle(service).manifest.name} 커넥터 연결
      </Button>
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
