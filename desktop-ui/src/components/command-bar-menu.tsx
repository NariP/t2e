import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Pressable } from "@/components/ui/rows";
import { Select } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import type { BarStatus, Settings } from "@/lib/ipc.generated";
import { Crosshair, Ellipsis, Keyboard, RotateCcw, X } from "lucide-react";
import type { ReactNode } from "react";

const ROW = "flex items-start gap-2 rounded-lg px-2 py-1.5 text-left text-sm leading-5";
const ACTION = `${ROW} group-hover:bg-accent group-disabled:opacity-50`;
const PRESS = "group block w-full disabled:pointer-events-none";

function Lead({ children }: { children?: ReactNode }) {
  return (
    <span className="flex h-5 w-4 shrink-0 items-center [&_svg]:size-4" aria-hidden>
      {children}
    </span>
  );
}

function contextLabel(context: BarStatus["context"]) {
  if (!context) return "";
  return context.windowTitle ? `${context.appName} · ${context.windowTitle}` : context.appName;
}

export function CommandBarMenu({
  state,
  open,
  onOpenChange,
  onPlaced,
  canReset,
  onReset,
  onDismiss,
  onSettings,
}: {
  state: BarStatus;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onPlaced: (element: HTMLElement | null) => void;
  canReset: boolean;
  onReset: () => void;
  onDismiss: () => void;
  onSettings: (enabled: boolean, shortcut: Settings["shortcut"], attach: boolean) => void;
}) {
  const { enabled, shortcut, attachFrontmostWindow: attach } = state.settings;
  const attached = attach ? contextLabel(state.context) : "";
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <Button type="button" variant="ghost" size="icon" aria-label="더 보기">
          <Ellipsis />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        ref={onPlaced}
        side="bottom"
        align="end"
        sideOffset={10}
        avoidCollisions={false}
        aria-label="티이 오버레이 메뉴"
        className="z-50 flex w-64 flex-col rounded-xl border bg-popover p-1 text-popover-foreground shadow-lg"
      >
        <div className={ROW}>
          <Lead>
            <Crosshair />
          </Lead>
          <span className="min-w-0 flex-1">
            현재 창 정보 첨부
            {attached && (
              <span
                className="block truncate text-xs leading-4 text-muted-foreground"
                title={attached}
              >
                {attached}
              </span>
            )}
          </span>
          <Switch
            label="현재 창 정보 첨부"
            checked={attach}
            onChange={(next) => onSettings(enabled, shortcut, next)}
          />
        </div>
        <Pressable type="button" className={PRESS} disabled={!canReset} onClick={onReset}>
          <span className={ACTION}>
            <Lead>
              <RotateCcw />
            </Lead>
            새 세션
          </span>
        </Pressable>
        <div className="my-1 border-t" />
        <div className={ROW}>
          <Lead>
            <Keyboard />
          </Lead>
          <span className="flex-1">전역 단축키</span>
          <Switch
            label="전역 단축키"
            checked={enabled}
            onChange={(next) => onSettings(next, shortcut, attach)}
          />
        </div>
        <div className={`${ROW} items-center`}>
          <Lead />
          <span className="flex-1">단축키</span>
          <Select
            compact
            label="티이 오버레이 단축키"
            value={shortcut}
            options={[
              { value: "Alt+Space", label: "⌥ Space" },
              { value: "Alt+Shift+Space", label: "⌥ ⇧ Space" },
            ]}
            onValueChange={(next) => {
              if (next === "Alt+Space" || next === "Alt+Shift+Space")
                onSettings(enabled, next, attach);
            }}
          />
        </div>
        <div className="my-1 border-t" />
        <Pressable type="button" className={PRESS} aria-label="오버레이 닫기" onClick={onDismiss}>
          <span className={ACTION}>
            <Lead>
              <X />
            </Lead>
            <span className="flex-1">오버레이 닫기</span>
            <span className="text-xs text-muted-foreground">Esc</span>
          </span>
        </Pressable>
      </PopoverContent>
    </Popover>
  );
}
