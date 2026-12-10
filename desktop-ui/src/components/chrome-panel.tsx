import { ORGS, SHARED, isTag, tagLabel } from "@/lib/orgs";
import { nativeWorkspace, remoteWorkspace } from "@/lib/workspace";
import { useState } from "react";
import { BrowserExtensionPanel } from "./browser-extension-panel";
import { Select } from "./ui/select";
export function ChromePanel({ scope }: { scope: string; active: boolean }) {
  const [tag = ""] = scope.split(":");
  const local = nativeWorkspace && !remoteWorkspace;
  const [selected, setSelected] = useState<string>(SHARED);
  const org = isTag(tag) ? tag : selected;
  return (
    <section className="tool-pane chrome-panel">
      <header className="chrome-panel-heading">
        <h2>Chrome 연결</h2>
      </header>
      {tag === "all" && (
        <Select
          label="Chrome 계정 태그"
          value={org}
          onValueChange={setSelected}
          options={[
            { value: SHARED, label: tagLabel(SHARED) },
            ...ORGS.map((o) => ({ value: o.id, label: o.personal ? `${o.name} · ${o.id}` : o.id })),
          ]}
        />
      )}
      {local ? (
        <BrowserExtensionPanel key={org} tag={org} />
      ) : (
        <p>Chrome 연결은 Mac 앱에서 설정해 주세요.</p>
      )}
    </section>
  );
}
