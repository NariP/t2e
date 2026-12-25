import { useText } from "@/features/organizations/language";
import { signals } from "@/lib/signals";
import { nativeWorkspace, remoteWorkspace } from "@/lib/workspace";
import type { ReactNode } from "react";
import { ConnectionGuideLabel, useGuideFinished } from "./connection-guide";
import { Button } from "./ui/button";
import { AppTabs } from "./ui/tabs";

export function SettingsTabs({
  tab,
  setTab,
  children,
}: {
  tab: string;
  setTab: (tab: string) => void;
  children: ReactNode;
}) {
  const t = useText();
  const guideFinished = useGuideFinished();
  return (
    <>
      <div className="flex items-center justify-between gap-3 px-6 pt-[18px]">
        <h2 className="m-0 text-lg font-bold">{t("Connections & Settings", "연결 및 설정")}</h2>
        {!remoteWorkspace && !guideFinished && (
          <Button variant="outline" size="sm" onClick={() => signals.openGuide.send()}>
            <ConnectionGuideLabel />
          </Button>
        )}
      </div>
      <AppTabs
        className="settings-tabs"
        value={tab}
        onValueChange={setTab}
        label={t("Settings sections", "설정 종류")}
        items={[
          { id: "general", label: t("General", "일반") },
          ...(!remoteWorkspace ? [{ id: "organizations", label: t("Organizations", "조직") }] : []),
          { id: "agents", label: t("AI · Profiles", "AI · 프로필") },
          { id: "remote", label: t("Remote access", "원격 연결") },
          ...(!remoteWorkspace
            ? [{ id: "servers", label: t("Cloud server", "클라우드 서버") }]
            : []),
          ...(!remoteWorkspace ? [{ id: "addons", label: t("Add-ons", "애드온") }] : []),
          ...(nativeWorkspace && !remoteWorkspace
            ? [{ id: "overlay", label: t("Tii Overlay", "티이 오버레이") }]
            : []),
        ]}
      >
        {children}
      </AppTabs>
    </>
  );
}
