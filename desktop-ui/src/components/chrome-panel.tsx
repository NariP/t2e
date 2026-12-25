import { useText } from "@/features/organizations/language";
import { ORGS, isTag } from "@/lib/orgs";
import { nativeWorkspace, remoteWorkspace } from "@/lib/workspace";
import { useState } from "react";
import { BrowserExtensionPanel } from "./browser-extension-panel";
import { Select } from "./ui/select";
export function ChromePanel({ scope }: { scope: string; active: boolean }) {
  const t = useText();
  const [tag = ""] = scope.split(":");
  const local = nativeWorkspace && !remoteWorkspace;
  const [selected, setSelected] = useState<string>(ORGS[0]?.id ?? "");
  const org = isTag(tag) ? tag : selected;
  return (
    <section className="tool-pane chrome-panel">
      <header className="chrome-panel-heading">
        <h2>{t("Connect Chrome", "Chrome 연결")}</h2>
      </header>
      {tag === "all" && (
        <Select
          label={t("Chrome account tag", "Chrome 계정 태그")}
          value={org}
          onValueChange={setSelected}
          options={ORGS.map((o) => ({ value: o.id, label: o.name }))}
        />
      )}
      {local ? (
        <BrowserExtensionPanel key={org} tag={org} />
      ) : (
        <p>
          {t(
            "Set up the Chrome connection in the Mac app.",
            "Chrome 연결은 Mac 앱에서 설정해 주세요.",
          )}
        </p>
      )}
    </section>
  );
}
