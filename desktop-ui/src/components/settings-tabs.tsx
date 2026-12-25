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
  const guideFinished = useGuideFinished();
  return (
    <>
      <div className="flex items-center justify-between gap-3 px-6 pt-[18px]">
        <h2 className="m-0 text-lg font-bold">연결 및 설정</h2>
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
        label="설정 종류"
        items={[
          { id: "general", label: "일반" },
          ...(!remoteWorkspace ? [{ id: "organizations", label: "조직" }] : []),
          { id: "agents", label: "AI · 프로필" },
          { id: "remote", label: "원격 연결" },
          ...(!remoteWorkspace ? [{ id: "servers", label: "클라우드 서버" }] : []),
          ...(!remoteWorkspace ? [{ id: "addons", label: "애드온" }] : []),
          ...(nativeWorkspace && !remoteWorkspace
            ? [{ id: "overlay", label: "티이 오버레이" }]
            : []),
        ]}
      >
        {children}
      </AppTabs>
    </>
  );
}
