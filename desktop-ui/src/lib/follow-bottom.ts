const NEAR_BOTTOM = 80;
const AT_BOTTOM = 8;
type Place = { top: number; height: number };
export function followsBottom(
  following: boolean,
  before: Place,
  now: Place & { bottom: number },
): boolean {
  const left = now.bottom - now.top;
  if (left <= AT_BOTTOM) return true;
  if (left >= NEAR_BOTTOM) return false;
  if (now.height !== before.height) return following;
  return now.top > before.top || (following && now.top === before.top);
}
