import { type Text, useText } from "@/features/organizations/language";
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
const monthNames = (t: Text) => [
  t("January", "1월"),
  t("February", "2월"),
  t("March", "3월"),
  t("April", "4월"),
  t("May", "5월"),
  t("June", "6월"),
  t("July", "7월"),
  t("August", "8월"),
  t("September", "9월"),
  t("October", "10월"),
  t("November", "11월"),
  t("December", "12월"),
];
const weekdays = (t: Text) => [
  t("Sun", "일"),
  t("Mon", "월"),
  t("Tue", "화"),
  t("Wed", "수"),
  t("Thu", "목"),
  t("Fri", "금"),
  t("Sat", "토"),
];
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
  const t = useText();
  const months = monthNames(t);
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
          aria-label={`${label}: ${value || t("Not chosen", "고르지 않음")}`}
          className={className}
        >
          <CalendarDays size={16} />
          {picked
            ? t("{month} {day}, {year}", "{year}년 {month} {day}일", {
                year: picked.y,
                month: months[picked.m] ?? "",
                day: picked.d,
              })
            : t("Choose a date", "날짜 고르기")}
        </Button>
      </PopoverTrigger>
      <PopoverContent className="ui-calendar" align="start" sideOffset={6}>
        <div className="ui-calendar-head">
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={t("Previous month", "이전 달")}
            onClick={() => move(-1)}
          >
            <ChevronLeft />
          </Button>
          {t("{month} {year}", "{year}년 {month}", { year: view.y, month: months[view.m] ?? "" })}
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={t("Next month", "다음 달")}
            onClick={() => move(1)}
          >
            <ChevronRight />
          </Button>
        </div>
        <div className="ui-calendar-grid">
          {weekdays(t).map((d) => (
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
