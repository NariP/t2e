import { useText } from "@/features/organizations/language";
import { type BotAskKind, type BotRow, type BotScope, botAskOptions } from "@/lib/bots";
import type { Project } from "@/lib/workspace";
import { Checkbox } from "./ui/checkbox";
import { Radio, RadioGroup } from "./ui/radio-group";

export function normalizeBotScope(bot: BotRow, own: Project[]): BotScope {
  const scope = bot.scope ?? { kind: "projects", ids: [bot.projectId] };
  if (!bot.org) return scope;
  if (scope.kind === "projects") {
    const available = new Set(own.map((p) => p.id));
    const ids = [...new Set(scope.ids)].filter((id) => available.has(id));
    if (ids.length) return { kind: "projects", ids };
  }
  return { kind: "orgs", orgs: [bot.org] };
}

function toggle<T extends string>(values: T[], value: T, checked: boolean) {
  return checked ? [...values, value] : values.filter((item) => item !== value);
}

export function BotPermissionsFields({
  org,
  projects,
  scope,
  ask,
  disabled,
  onScope,
  onAsk,
}: {
  org?: string;
  projects: Project[];
  scope: BotScope;
  ask: BotAskKind[];
  disabled: boolean;
  onScope: (update: (scope: BotScope) => BotScope) => void;
  onAsk: (update: (ask: BotAskKind[]) => BotAskKind[]) => void;
}) {
  const t = useText();
  function chooseScope(kind: string) {
    if (kind === "orgs" && org) onScope(() => ({ kind, orgs: [org] }));
    if (kind === "projects") onScope(() => ({ kind, ids: [] }));
  }

  return (
    <>
      <fieldset>
        <legend>{t("Scope", "범위")}</legend>
        <RadioGroup
          className="bot-choice"
          label={t("Scope", "범위")}
          value={scope.kind}
          disabled={disabled}
          onValueChange={chooseScope}
        >
          <Radio value="orgs" disabled={!org}>
            {t("This whole organization", "이 조직 전체")}
          </Radio>
          <Radio value="projects">{t("Choose projects", "프로젝트 선택")}</Radio>
        </RadioGroup>
        {scope.kind === "projects" && (
          <div className="bot-project-picks">
            {projects.map((project) => (
              <Checkbox
                key={project.id}
                checked={scope.ids.includes(project.id)}
                disabled={disabled}
                onChange={(checked) =>
                  onScope((current) => {
                    if (current.kind !== "projects") return current;
                    return { kind: "projects", ids: toggle(current.ids, project.id, checked) };
                  })
                }
              >
                {project.name}
              </Checkbox>
            ))}
            {!projects.length && (
              <small>{t("No linked projects.", "연결한 프로젝트가 없어요.")}</small>
            )}
            {projects.length > 0 && !scope.ids.length && (
              <small>
                {t("Choose at least one project.", "프로젝트를 하나 이상 선택해 주세요.")}
              </small>
            )}
          </div>
        )}
      </fieldset>
      <fieldset>
        <legend>
          {t("Tasks that can go ahead without asking", "확인 없이 진행할 수 있는 작업")}
        </legend>
        <div className="bot-autonomy">
          {botAskOptions(t).map(({ id, label, hint }) => (
            <Checkbox
              key={id}
              checked={ask.includes(id)}
              disabled={disabled}
              onChange={(checked) => onAsk((current) => toggle(current, id, checked))}
            >
              <strong>{label}</strong>
              <small>{hint}</small>
            </Checkbox>
          ))}
        </div>
      </fieldset>
    </>
  );
}
