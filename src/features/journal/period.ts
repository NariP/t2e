export type Period = "day" | "week" | "month";
export function dateKey(value = new Date()) {
  return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, "0")}-${String(value.getDate()).padStart(2, "0")}`;
}
export function periodRange(date: string, period: Period) {
  const start = new Date(`${date}T12:00:00`);
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(date) || dateKey(start) !== date)
    throw new Error("Choose a valid calendar date.");
  const end = new Date(start);
  if (period === "week") {
    start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
    end.setTime(start.getTime());
    end.setDate(end.getDate() + 6);
  } else if (period === "month") {
    start.setDate(1);
    end.setMonth(end.getMonth() + 1, 0);
  }
  return { start: dateKey(start), end: dateKey(end) };
}
