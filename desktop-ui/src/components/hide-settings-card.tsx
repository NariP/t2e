import { useDirectory } from "@/features/organizations/store";
import { useBots } from "@/lib/bots";
import { setHide, useHide } from "@/lib/hide-mode";
import { ORGS } from "@/lib/orgs";
import { Checkbox } from "./ui/checkbox";
import { Switch } from "./ui/switch";

export function HideSettings() {
  const hide = useHide();
  const bots = useBots();
  const { directory } = useDirectory();
  const activeBots = bots.filter((bot) => bot.status === "active" || bot.status === "paused");
  const dirOrgs = directory?.organizations ?? [];
  const orgRows = dirOrgs.length
    ? dirOrgs.map((o) => ({ id: o.id, label: o.name }))
    : ORGS.map((o) => ({ id: o.id, label: o.label }));
  const orgIds = new Set(orgRows.map((o) => o.id));
  const unscopedBots = activeBots.filter(
    (bot) => bot.scope.kind !== "orgs" || !bot.scope.orgs.some((id) => orgIds.has(id)),
  );
  const toggle = (key: "orgs" | "bots", id: string, on: boolean) =>
    setHide({ [key]: on ? [...hide[key], id] : hide[key].filter((value) => value !== id) });

  return (
    <section className="settings-section hide-settings">
      <div className="settings-head-group">
        <h3>{hide.on ? "화면 표시" : "가리기"}</h3>
        {!hide.on && (
          <p className="settings-hint">
            남에게 화면을 보여 줄 때 고른 조직과 봇을 화면에서 뺍니다. 데이터는 그대로이고 뒤에서
            도는 일도 계속 돕니다.
          </p>
        )}
      </div>
      <div className="settings-row">
        <span className="settings-label">
          {hide.on ? "기본 보기로" : "지금 가리기"}
          <small>단축키 ⌘⇧H</small>
        </span>
        <Switch
          label={hide.on ? "기본 보기로" : "지금 가리기"}
          checked={hide.on}
          onChange={(on) => setHide({ on })}
        />
      </div>
      {!hide.on && (
        <>
          <div className="flex flex-col gap-2.5">
            {orgRows.map(({ id, label }) => {
              const orgHidden = hide.orgs.includes(id);
              const orgBots = activeBots.filter(
                (bot) => bot.scope.kind === "orgs" && bot.scope.orgs.includes(id),
              );
              return (
                <div
                  className="flex flex-col gap-2 rounded-xl border border-border/60 bg-card/80 px-3.5 py-3"
                  key={id}
                >
                  <div className="flex items-center justify-between gap-2">
                    <Checkbox checked={orgHidden} onChange={(on) => toggle("orgs", id, on)}>
                      {label}
                    </Checkbox>
                    {orgHidden && <small className="settings-hint">하위 봇 포함 가려짐</small>}
                  </div>
                  {orgBots.length > 0 && (
                    <div className="flex flex-wrap gap-x-4 gap-y-2 pl-6">
                      {orgBots.map((bot) => (
                        <Checkbox
                          key={`${id}:${bot.id}`}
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
              <div className="flex flex-col gap-2 rounded-xl border border-border/60 bg-card/80 px-3.5 py-3">
                <span className="settings-label">기타 봇</span>
                <div className="flex flex-wrap gap-x-4 gap-y-2 pl-6">
                  {unscopedBots.map((bot) => (
                    <Checkbox
                      key={bot.id}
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
            <span className="settings-label">가린 봇이 다른 프로젝트에서 한 일도 가리기</span>
            <Switch
              label="가린 봇이 다른 프로젝트에서 한 일도 가리기"
              checked={hide.shared}
              onChange={(shared) => setHide({ shared })}
            />
          </div>
        </>
      )}
    </section>
  );
}
