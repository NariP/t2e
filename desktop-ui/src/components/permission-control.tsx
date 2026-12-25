import { type Text, useText } from "@/features/organizations/language";
import type { PermissionMode } from "@/lib/workspace";
import { Check, Shield, ShieldAlert, ShieldCheck } from "lucide-react";
import { Button } from "./ui/button";
import { Popover, PopoverClose, PopoverContent, PopoverTrigger } from "./ui/popover";
import { Item } from "./ui/rows";
type Mode = [PermissionMode, string, string];
const permissionModes = (t: Text): [Mode, ...Mode[]] => [
  [
    "bypass",
    t("Allow all", "전체 허용"),
    t(
      "Allows file changes and commands without separate approval.",
      "파일 변경과 명령 실행을 별도 승인 없이 허용해요.",
    ),
  ],
  [
    "guarded",
    t("Risky only", "위험한 것만"),
    t(
      "Asks first only for high-impact tasks like deleting, deploying or paying.",
      "삭제·배포·결제처럼 영향이 큰 작업만 먼저 물어봐요.",
    ),
  ],
  [
    "ask",
    t("Ask for approval", "승인 요청"),
    t(
      "Checks with you before running tasks that need approval.",
      "승인이 필요한 작업은 실행 전에 확인해요.",
    ),
  ],
];
const modeIcons: Record<PermissionMode, typeof Shield> = {
  bypass: Shield,
  guarded: ShieldAlert,
  ask: ShieldCheck,
};
export function PermissionControl({
  value,
  onChange,
  disabled = false,
}: { value: PermissionMode; onChange: (v: PermissionMode) => void; disabled?: boolean }) {
  const t = useText();
  const modes = permissionModes(t);
  const current = modes.find((m) => m[0] === value) ?? modes[0];
  const Icon = modeIcons[value] ?? ShieldCheck;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          type="button"
          className="composer-tools-trigger"
          disabled={disabled}
          aria-label={t("Run permissions: {mode}", "실행 권한: {mode}", { mode: current[1] })}
        >
          <Icon />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        className="composer-tools-popover permission-popover"
        aria-label={t("Run permissions", "실행 권한")}
        side="top"
        align="start"
        sideOffset={10}
        collisionPadding={12}
      >
        <p className="permission-heading">{t("Run permissions", "실행 권한")}</p>
        {modes.map(([id, label]) => (
          <PopoverClose asChild key={id}>
            <Item size="sm" type="button" aria-pressed={value === id} onClick={() => onChange(id)}>
              <span className="permission-check" aria-hidden="true">
                {value === id && <Check size={14} />}
              </span>
              <span>{label}</span>
            </Item>
          </PopoverClose>
        ))}
        <p className="permission-description">{current[2]}</p>
      </PopoverContent>
    </Popover>
  );
}
