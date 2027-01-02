import { Button } from "@/components/ui/button";
import { textFor } from "@/lib/translation";
import { Check, CircleUserRound, LoaderCircle, X } from "lucide-react";
import type { ReactNode } from "react";
import type { ChromeProfile } from "./model";

export type TileState = "idle" | "pending" | "paired" | "failed";

const BADGE = "flex size-[18px] items-center justify-center rounded-full text-background";
const MARKS: Record<TileState, ReactNode> = {
  idle: null,
  pending: <LoaderCircle className="size-4 animate-spin text-ring motion-reduce:animate-none" />,
  paired: (
    <span className={`${BADGE} bg-success`}>
      <Check className="size-3" strokeWidth={3} />
    </span>
  ),
  failed: (
    <span className={`${BADGE} bg-destructive`}>
      <X className="size-3" strokeWidth={3} />
    </span>
  ),
};
const stateNames = (language: "en" | "ko"): Record<TileState, string> => {
  const t = textFor(language);
  return {
    idle: "",
    pending: t("Connecting", "연결 중"),
    paired: t("Connected", "연결됨"),
    failed: t("Not connected", "연결 안 됨"),
  };
};
const FRAME =
  "flex h-9 w-full items-center gap-2 rounded-md border px-3 text-sm font-medium shadow-xs";

export function ProfileTile({
  profile,
  same,
  state,
  language,
  disabled,
  onConnect,
  onDisconnect,
}: {
  profile: ChromeProfile;
  same: ChromeProfile[];
  state: TileState;
  language: "en" | "ko";
  disabled: boolean;
  onConnect: () => void;
  onDisconnect: () => void;
}) {
  const t = textFor(language);
  const twin = same.some((other) => other.id !== profile.id && other.name === profile.name);
  const name = stateNames(language)[state];
  const body = (
    <>
      <CircleUserRound className="size-[18px] shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1 truncate text-left" title={profile.account || undefined}>
        <span>{profile.name}</span>
        {twin && (
          <span className="ml-1.5 text-muted-foreground text-xs">
            {profile.account || profile.id}
          </span>
        )}
      </span>
    </>
  );
  const mark = (
    <span
      role={name ? "img" : undefined}
      aria-label={name || undefined}
      className="flex size-[18px] shrink-0 items-center justify-center"
    >
      {MARKS[state]}
    </span>
  );
  if (state === "paired")
    return (
      <div
        data-state={state}
        className={`group ${FRAME} border-primary bg-accent ${disabled ? "opacity-50" : ""}`}
      >
        {body}
        <span className="group-focus-within:hidden group-hover:hidden">{mark}</span>
        <Button
          variant="link"
          size="xs"
          className="sr-only h-auto p-0 text-foreground text-xs underline group-focus-within:not-sr-only group-hover:not-sr-only"
          disabled={disabled}
          onClick={onDisconnect}
        >
          {t("Disconnect", "연결 해제")}
        </Button>
      </div>
    );
  return (
    <Button
      variant="outline"
      data-state={state}
      aria-pressed={state === "pending"}
      className={`${FRAME} justify-start ${state === "pending" ? "border-primary bg-accent disabled:opacity-100" : ""}`}
      disabled={disabled}
      onClick={onConnect}
    >
      {body}
      {mark}
    </Button>
  );
}
