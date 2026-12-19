import { signals } from "@/lib/signals";
import { remoteWorkspace } from "@/lib/workspace";
import type { ReactNode } from "react";
import { ConnectionGuideLabel } from "./connection-guide";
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
  return (
    <>
      <div className="tool-controls">
        <h2>연결 및 설정</h2>
        {!remoteWorkspace && (
          <Button variant="outline" size="sm" onClick={() => signals.openGuide.send()}>
            <ConnectionGuideLabel />
          </Button>
        )}
      </div>
      <AppTabs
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
        ]}
      >
        {children}
      </AppTabs>
    </>
  );
}
