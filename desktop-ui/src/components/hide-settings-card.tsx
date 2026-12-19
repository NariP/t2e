import { useDirectory } from "@/features/organizations/store";
import { useBots } from "@/lib/bots";
import { setHide, useHide } from "@/lib/hide-mode";
import { ORGS } from "@/lib/orgs";
import { Checkbox } from "./ui/checkbox";
import { Switch } from "./ui/switch";

function orgHideStatus(orgHidden: boolean, totalBots: number, hiddenBots: number): string {
  if (orgHidden && totalBots > 0) return `조직과 소속 봇 ${totalBots}개 전체 가림`;
  if (orgHidden) return "조직 전체 가림";
  if (hiddenBots > 0) return `일부 봇 가림 (${hiddenBots}/${totalBots})`;
  return "";
}

export function HideSettings() {
  const hide = useHide();
  const bots = useBots();
  const { directory } = useDirectory();
  const activeBots = bots.filter((bot) => bot.status === "active" || bot.status === "paused");
  const dirOrgs = directory?.organizations ?? [];
  const orgRows = dirOrgs.length
    ? dirOrgs.map((o) => ({ id: o.id, label: o.name, color: o.color }))
    : ORGS.map((o) => ({ id: o.id, label: o.label, color: undefined }));
  const orgIds = new Set(orgRows.map((o) => o.id));
  const unscopedBots = activeBots.filter(
    (bot) => bot.scope.kind !== "orgs" || !bot.scope.orgs.some((id) => orgIds.has(id)),
  );
  const toggle = (key: "orgs" | "bots", id: string, on: boolean) =>
    setHide({ [key]: on ? [...hide[key], id] : hide[key].filter((value) => value !== id) });

  return (
    <section className="settings-section hide-settings">
      <div className="settings-group-head">
        <div className="settings-head-group">
          <h3>{hide.on ? "화면 표시" : "화면 가리기"}</h3>
          {!hide.on && (
            <p className="settings-hint">
              남에게 화면을 보여 줄 때 선택한 조직과 봇을 화면에서 숨깁니다. 뒤에서 도는 작업은
              멈추지 않습니다.
            </p>
          )}
        </div>
      </div>
      <div className="settings-card">
        <div className="settings-row">
          <span className="settings-label">
            {hide.on ? "기본 보기로" : "지금 가리기"}
            <small>단축키 ⌘⇧H 로 언제든 켜고 끌 수 있습니다.</small>
          </span>
          <Switch
            label={hide.on ? "기본 보기로" : "지금 가리기"}
            checked={hide.on}
            onChange={(on) => setHide({ on })}
          />
        </div>
        {!hide.on && (
          <>
            <div className="flex flex-col gap-2.5 border-t border-border px-4 py-3.5">
              <div className="settings-label">
                <span>가릴 조직과 소속 봇</span>
                <small>
                  조직을 고르면 그 안의 모든 봇이 함께 가려집니다. 특정 봇만 가리려면 조직 체크 없이
                  봇만 고르세요.
                </small>
              </div>
              {orgRows.map(({ id, label, color }) => {
                const orgHidden = hide.orgs.includes(id);
                const orgBots = activeBots.filter(
                  (bot) => bot.scope.kind === "orgs" && bot.scope.orgs.includes(id),
                );
                const hiddenCount = orgBots.filter((bot) => hide.bots.includes(bot.id)).length;
                const statusText = orgHideStatus(orgHidden, orgBots.length, hiddenCount);
                return (
                  <div
                    className="flex flex-col gap-2 rounded-lg border border-border bg-secondary/30 px-3.5 py-3"
                    key={id}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <Checkbox checked={orgHidden} onChange={(on) => toggle("orgs", id, on)}>
                        <span className="inline-flex items-center gap-2 font-semibold">
                          <span
                            className="size-2 shrink-0 rounded-full bg-muted-foreground"
                            style={color ? { backgroundColor: color } : undefined}
                            aria-hidden="true"
                          />
                          {label}
                        </span>
                      </Checkbox>
                      {statusText && <small className="settings-hint">{statusText}</small>}
                    </div>
                    {orgBots.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 pl-6">
                        {orgBots.map((bot) => (
                          <Checkbox
                            key={`${id}:${bot.id}`}
                            className="rounded-full border border-border bg-card px-2.5 py-1 text-xs"
                            disabled={orgHidden}
                            checked={orgHidden || hide.bots.includes(bot.id)}
                            onChange={(on) => toggle("bots", bot.id, on)}
                          >
                            {bot.name}
                          </Checkbox>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
              {unscopedBots.length > 0 && (
                <div className="flex flex-col gap-2 rounded-lg border border-border bg-secondary/30 px-3.5 py-3">
                  <span className="text-[13px] font-semibold">기타 봇</span>
                  <div className="flex flex-wrap gap-1.5 pl-6">
                    {unscopedBots.map((bot) => (
                      <Checkbox
                        key={bot.id}
                        className="rounded-full border border-border bg-card px-2.5 py-1 text-xs"
                        checked={hide.bots.includes(bot.id)}
                        onChange={(on) => toggle("bots", bot.id, on)}
                      >
                        {bot.name}
                      </Checkbox>
                    ))}
                  </div>
                </div>
              )}
            </div>
            <div className="settings-row">
              <span className="settings-label">
                가린 봇이 다른 프로젝트에서 한 일도 가리기
                <small>공유 프로젝트의 대화 기록과 작업 카드에서도 해당 봇 흔적을 숨깁니다.</small>
              </span>
              <Switch
                label="가린 봇이 다른 프로젝트에서 한 일도 가리기"
                checked={hide.shared}
                onChange={(shared) => setHide({ shared })}
              />
            </div>
          </>
        )}
      </div>
    </section>
  );
}
