export type TimeWindow = { start: number; end: number };
export type MaintenanceRequest = { kind: "storage" } | { kind: "sleep"; window?: TimeWindow };
export function formatBytes(bytes: number) {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let n = bytes;
  let i = 0;
  while (n >= 1000 && i < units.length - 1) {
    n /= 1000;
    i++;
  }
  return `${Number(n.toFixed(2))} ${units[i]}`;
}
export function parseMaintenanceRequest(input: string): MaintenanceRequest | null {
  if (
    /저장\s*공간|캐시\s*(?:정리|용량)|디스크\s*용량|\b(?:storage|disk space|clean cache)\b/i.test(
      input,
    )
  )
    return { kind: "storage" };
  if (!/깨워|깨어|잠자기|절전|\b(?:awake|sleep)\b/i.test(input)) return null;
  const times = Array.from(
    input.matchAll(/(?:^|[^\d])(\d{1,2})(?:시(?:\s*(\d{1,2})분)?|:(\d{2}))/g),
    (match) => {
      const hour = Number(match[1]);
      const minute = Number(match[2] ?? match[3] ?? 0);
      return hour < 24 && minute < 60 ? hour * 60 + minute : -1;
    },
  );
  const [start = -1, end = -1] = times;
  return times.length === 2 && start >= 0 && end >= 0 && start !== end
    ? { kind: "sleep", window: { start, end } }
    : { kind: "sleep" };
}
