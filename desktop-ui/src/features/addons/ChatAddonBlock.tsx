import { ErrorLine } from "@/components/ui/error-line";
import { useState } from "react";
import { z } from "zod";
import { useDisplayLanguage, useText } from "../organizations/language";
import { AddonFrame, type FrameRequest } from "./AddonFrame";
import { scopeContext } from "./AddonTab";
import { isAddonView } from "./frame-document";
import { startAddonScript } from "./jobs";
import { builtinOf, useInstalledAddons } from "./model";
import { addonName } from "./names";

const blockSchema = z.object({
  addon: z.string().min(1).max(200),
  title: z.string().max(200).optional(),
  view: z.unknown(),
});

export function ChatAddonBlock({ source }: { source: string }) {
  const t = useText();
  const language = useDisplayLanguage();
  const { items, ready } = useInstalledAddons();
  const [notice, setNotice] = useState("");
  const parsed = blockSchema.safeParse(JSON.parse(source));
  if (!parsed.success || !isAddonView(parsed.data.view))
    return (
      <ErrorLine>
        {t("Check the add-on block format.", "애드온 블록 형식을 확인해 주세요.")}
      </ErrorLine>
    );
  const { addon: name, view } = parsed.data;
  const addon = items.find(
    (item) =>
      !builtinOf(item) &&
      (item.bundle.manifest.packageId === name || item.bundle.manifest.name === name),
  );
  if (!addon)
    return (
      <p className="muted">
        {ready
          ? t(
              "The {name} add-on is not installed, so the block is not shown.",
              "{name} 애드온이 설치되어 있지 않아 블록을 표시하지 않았어요.",
              { name },
            )
          : t("Preparing block…", "블록 준비 중…")}
      </p>
    );
  const title = parsed.data.title || addonName(addon.bundle.manifest, language);
  const scripts = (addon.bundle.manifest.scripts ?? []).filter(
    (s) => addon.bundle.files[s]?.type === "steps",
  );
  const request = (r: FrameRequest) => {
    if ((r.addon && r.addon !== addon.id) || !scripts.includes(r.script)) {
      setNotice(
        t(
          "Actions from other add-ons or unregistered actions do not run.",
          "다른 애드온이나 등록되지 않은 동작은 실행하지 않아요.",
        ),
      );
      return;
    }
    setNotice("");
    void startAddonScript(addon, r.script, scopeContext(""));
  };
  return (
    <figure
      className="chat-addon-block flex flex-col gap-2 overflow-hidden rounded-xl border border-border bg-card p-3"
      aria-label={title}
    >
      <figcaption className="text-[13px] font-medium">{title}</figcaption>
      <AddonFrame title={title} view={view} onRequest={request} />
      {notice && <output className="text-[13px] text-muted-foreground">{notice}</output>}
    </figure>
  );
}
