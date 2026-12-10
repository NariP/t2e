import { type CSSProperties, type ReactNode, useEffect, useEffectEvent, useState } from "react";
import { Button } from "../../components/ui/button";
import { Label } from "../../components/ui/label";
import { Select } from "../../components/ui/select";
import type { Conversation } from "./api";
import {
  type PaneState,
  type Side,
  activatePane,
  closePane,
  startPanes,
  transferType,
} from "./panes";
type Props = {
  current: string;
  conversations: Conversation[];
  ko: boolean;
  onSelect: (id: string) => void;
  children: (id: string) => ReactNode;
};
export function WorkspacePanes({ current, conversations, ko, onSelect, children }: Props) {
  const [saved, setSaved] = useState(() => startPanes(current));
  const [width, setWidth] = useState(50);
  const [target, setTarget] = useState("");
  const state = activatePane(saved, current);
  const t = (a: string, b: string) => (ko ? b : a);
  const known = new Map(conversations.map((c) => [c.id, c.title]));
  function apply(next: PaneState) {
    setSaved(next);
    onSelect(next.active[next.focus]);
  }
  function open(id: string, side?: Side) {
    if (known.has(id)) apply(activatePane(state, id, side));
  }
  const close = useEffectEvent(() => apply(closePane(state)));
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (
        !e.defaultPrevented &&
        e.metaKey &&
        !e.altKey &&
        !e.shiftKey &&
        e.key.toLowerCase() === "w"
      ) {
        e.preventDefault();
        close();
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
  const split = state.active.every((id) => known.has(id));
  const beside: Side = state.focus === 0 ? 1 : 0;
  return (
    <>
      {conversations.length > 1 && (
        <div className="workspace-toolbar">
          <Label>
            {t("Conversation to open beside", "나란히 열 대화")}
            <Select value={target} onChange={(e) => setTarget(e.target.value)}>
              <option value="">{t("Choose conversation", "대화 선택")}</option>
              {conversations
                .filter((c) => c.id !== current)
                .map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.title}
                  </option>
                ))}
            </Select>
          </Label>
          <Button
            variant="outline"
            disabled={!target || target === current}
            onClick={() => {
              open(target, beside);
              setTarget("");
            }}
          >
            {t("Open beside", "나란히 열기")}
          </Button>
          {split && (
            <Label>
              {t("Left pane width", "왼쪽 패널 너비")}
              <input
                type="range"
                min="25"
                max="75"
                value={width}
                onChange={(e) => setWidth(Number(e.target.value))}
              />
            </Label>
          )}
        </div>
      )}
      <div
        className="conversation-panes"
        data-split={split || undefined}
        style={{ "--first-pane": `${width}%` } as CSSProperties}
      >
        {([0, 1] as const)
          .filter((side) => known.has(state.active[side]))
          .map((side) => (
            <section
              key={side}
              data-conversation-pane={side}
              aria-label={
                side === 0
                  ? t("Left conversation", "왼쪽 대화")
                  : t("Right conversation", "오른쪽 대화")
              }
              onFocusCapture={() => {
                if (state.focus !== side) open(state.active[side], side);
              }}
              onDragOver={(e) => {
                if (Array.from(e.dataTransfer.types ?? []).includes(transferType))
                  e.preventDefault();
              }}
              onDrop={(e) => {
                if (!Array.from(e.dataTransfer.types ?? []).includes(transferType)) return;
                e.preventDefault();
                open(e.dataTransfer.getData(transferType), side);
              }}
            >
              <div role="tablist" aria-label={t("Conversation tabs", "대화 탭")}>
                {state.tabs[side]
                  .filter((id) => known.has(id))
                  .map((id) => (
                    <Button
                      key={id}
                      role="tab"
                      aria-selected={state.active[side] === id}
                      draggable
                      onDragStart={(e) => e.dataTransfer.setData(transferType, id)}
                      onClick={() => open(id, side)}
                    >
                      {known.get(id)}
                    </Button>
                  ))}
                <Button
                  variant="ghost"
                  aria-label={t("Close current tab", "현재 탭 닫기")}
                  onClick={() => apply(closePane({ ...state, focus: side }))}
                >
                  ×
                </Button>
              </div>
              <div role="tabpanel" aria-label={known.get(state.active[side])}>
                {children(state.active[side])}
              </div>
            </section>
          ))}
      </div>
    </>
  );
}
