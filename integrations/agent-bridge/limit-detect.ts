const pattern = /usage limit|weekly limit|rate[ _.-]?limit|hit your [\w\s-]*limit|limit reached|quota (exceeded|reached)|exceeded your (current )?quota|사용(량)? ?한도|한도(에|를) (도달|초과)/i;
export function isUsageLimit(text: unknown): boolean {
  return typeof text === 'string' && pattern.test(text);
}
export const RATE_WAIT_MS = 45000;
export function rateLimited(...texts: unknown[]): boolean {
  return texts.some(t => typeof t === 'string' && /\b429\b|too many requests|rate[ _.-]?limit/i.test(t));
}
