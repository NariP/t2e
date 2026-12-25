import { useText } from "@/features/organizations/language";
import { displayLanguage, watchDisplayLanguage } from "@/lib/error-text";
import { hidesOrg, useHide } from "@/lib/hide-mode";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { builtinOf, useInstalledAddons } from "../features/addons/model";
import { useDirectory } from "../features/organizations/store";
import { ReadConsole } from "../features/usage/Billing";
import { Balances } from "../features/usage/Panel";
import { ErrorLine } from "./ui/error-line";
import { Select } from "./ui/select";
import { clearFailure, notifyFailure } from "./ui/toast";

export function ProviderBalances({
  org,
  active = true,
}: { org: string; openConsole: (url: string, org: string) => void; active?: boolean }) {
  const t = useText();
  const language = useSyncExternalStore(watchDisplayLanguage, displayLanguage, displayLanguage);
  const { directory, error } = useDirectory();
  const hide = useHide();
  const billing = useInstalledAddons().items.find((item) => builtinOf(item) === "usage");
  const services = [...new Set((billing?.bundle.manifest.pages ?? []).map((p) => p.service))];
  const [chosen, choose] = useState("");
  const visible = useMemo(
    () => (directory?.organizations ?? []).filter((o) => !hidesOrg(hide, o.id)),
    [directory, hide],
  );
  const fallbackOrg = visible.some((o) => o.id === directory?.current)
    ? directory?.current
    : visible[0]?.id;
  const activeChosen = visible.some((o) => o.id === chosen) ? chosen : undefined;
  const consoleOrg =
    org !== "all" && visible.some((o) => o.id === org) ? org : (activeChosen ?? fallbackOrg ?? "");

  useEffect(() => {
    if (error)
      notifyFailure("usage-orgs", error, {
        en: "Could not load organizations.",
        ko: "조직 목록을 불러오지 못했어요.",
      });
    else clearFailure("usage-orgs");
  }, [error]);

  if (!active) return null;
  return (
    <section className="tool-pane provider-balances">
      {error && (
        <ErrorLine
          error={error}
          failed={t("Could not load organizations.", "조직 목록을 불러오지 못했어요.")}
        />
      )}
      <div className="flex flex-col gap-3">
        <Balances org={org} language={language} />
        {billing && services.length > 0 && consoleOrg && (
          <>
            {org === "all" && visible.length > 1 && (
              <Select
                label={t("Organization to save the billing console to", "결제 콘솔을 저장할 조직")}
                value={consoleOrg}
                onValueChange={choose}
                options={visible.map((o) => ({ value: o.id, label: o.name }))}
              />
            )}
            <ReadConsole
              key={consoleOrg}
              org={consoleOrg}
              ko={language === "ko"}
              services={services}
            />
          </>
        )}
      </div>
    </section>
  );
}
