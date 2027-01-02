import { ErrorLine } from "@/components/ui/error-line";
import { useText } from "@/features/organizations/language";
import { errorMessage } from "@/lib/error-text";
import { useEffect, useState } from "react";
import {
  type loopbackIds,
  loopbackService,
  notificationDeclarations,
  notificationIds,
} from "#notification-declarations";
import { GoogleAccount } from "../features/artifacts/GoogleAccount";
import { TelegramAccount } from "../features/artifacts/TelegramAccount";
import { type Artifact, serviceBundle } from "../features/artifacts/author";
import { library } from "../features/artifacts/client";
import { attempt } from "../lib/attempt";
import { nativeWorkspace, remoteWorkspace } from "../lib/workspace";
import { Button } from "./ui/button";

type Service = (typeof loopbackIds)[number] | (typeof notificationIds)[number];

export const phoneService = notificationIds.find((id) => {
  const { auth } = notificationDeclarations[id];
  return "flow" in auth && auth.flow === "mtproto-phone";
});

export function ConnectorAccount({
  org,
  service,
  onConnected,
}: {
  org: string;
  service: Service;
  onConnected?: () => void;
}) {
  const t = useText();
  const [item, setItem] = useState<Artifact>();
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const allowed = nativeWorkspace && !remoteWorkspace && !!org && org !== "all";
  useEffect(() => {
    if (!allowed) return;
    let live = true;
    library
      .list({ org })
      .then((rows) => {
        if (live)
          setItem(
            rows.find(({ bundle: { manifest } }) => {
              const id =
                manifest.service ?? loopbackService(manifest.provider)?.id ?? manifest.provider;
              return id === service;
            }),
          );
      })
      .catch((e) => {
        if (live)
          setError(
            errorMessage(
              e,
              t("Connector accounts couldn't be loaded.", "커넥터 계정을 불러오지 못했어요."),
            ),
          );
      })
      .finally(() => {
        if (live) setBusy(false);
      });
    return () => {
      live = false;
    };
  }, [org, service, allowed, t]);

  if (!allowed)
    return (
      <p>
        {t(
          "Choose an organization before connecting an account.",
          "연결할 조직을 선택한 뒤 계정을 연결해 주세요.",
        )}
      </p>
    );
  if (item)
    return service === phoneService ? (
      <TelegramAccount item={item} organization={org} onConnected={onConnected} />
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
            { org },
          ),
        );
      },
      (e) =>
        setError(
          errorMessage(
            e,
            t("The connector account couldn't be changed.", "커넥터 계정을 바꾸지 못했어요."),
          ),
        ),
      () => setBusy(false),
    );
  }
  return (
    <div className="flex flex-col items-start gap-2">
      <Button disabled={busy} onClick={() => void add()}>
        {t("Connect the {service} connector", "{service} 커넥터 연결", {
          service: serviceBundle(service).manifest.name,
        })}
      </Button>
      <ErrorLine>{error}</ErrorLine>
    </div>
  );
}
