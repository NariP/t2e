import { CalendarDays, ChevronLeft, ChevronRight } from "lucide-react";
import { useState } from "react";
import { Button } from "./button";
import { Popover, PopoverContent, PopoverTrigger } from "./popover";
import "./controls.css";
import { slotKeys } from "../../lib/keys";
const pad = (n: number) => String(n).padStart(2, "0");
const iso = (y: number, m: number, d: number) => `${y}-${pad(m + 1)}-${pad(d)}`;
const parse = (value: string) => {
  const [y, m, d] = value.split("-").map(Number);
  return y && m && d ? { y, m: m - 1, d } : null;
};
export function DatePicker({
  value,
  onChange,
  label,
  disabled,
  className,
}: {
  value: string;
  onChange: (value: string) => void;
  label: string;
  disabled?: boolean;
  className?: string;
}) {
  const picked = parse(value);
  const now = new Date();
  const [open, setOpen] = useState(false);
  const [view, setView] = useState(() => ({
    y: picked?.y ?? now.getFullYear(),
    m: picked?.m ?? now.getMonth(),
  }));
  const first = new Date(view.y, view.m, 1).getDay();
  const days = new Date(view.y, view.m + 1, 0).getDate();
  const move = (delta: number) =>
    setView((v) => {
      const d = new Date(v.y, v.m + delta, 1);
      return { y: d.getFullYear(), m: d.getMonth() };
    });
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next && picked) setView({ y: picked.y, m: picked.m });
      }}
    >
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          disabled={disabled}
          aria-label={`${label}: ${value || "고르지 않음"}`}
          className={className}
        >
          <CalendarDays size={16} />
          {picked ? `${picked.y}년 ${picked.m + 1}월 ${picked.d}일` : "날짜 고르기"}
        </Button>
      </PopoverTrigger>
      <PopoverContent className="ui-calendar" align="start" sideOffset={6}>
        <div className="ui-calendar-head">
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label="이전 달"
            onClick={() => move(-1)}
          >
            <ChevronLeft size={14} />
          </Button>
          {view.y}년 {view.m + 1}월
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label="다음 달"
            onClick={() => move(1)}
          >
            <ChevronRight size={14} />
          </Button>
        </div>
        <div className="ui-calendar-grid">
          {["일", "월", "화", "수", "목", "금", "토"].map((d) => (
            <small key={d}>{d}</small>
          ))}
          {slotKeys("gap", first).map((key) => (
            <span key={key} />
          ))}
          {Array.from({ length: days }, (_, i) => {
            const day = iso(view.y, view.m, i + 1);
            return (
              <button
                type="button"
                key={day}
                aria-pressed={day === value}
                data-today={
                  day === iso(now.getFullYear(), now.getMonth(), now.getDate()) || undefined
                }
                onClick={() => {
                  onChange(day);
                  setOpen(false);
                }}
              >
                {i + 1}
              </button>
            );
          })}
        </div>
      </PopoverContent>
    </Popover>
  );
}
