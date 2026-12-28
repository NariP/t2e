import { terms } from "./recognition.ts";
const pattern = new RegExp(
  String.raw`${terms("usage_limits")}|(?:${terms("limit_noun")})(?:${terms("limit_particles")}) (?:${terms("limit_actions")})`,
  "i",
);
export function isUsageLimit(text: unknown): boolean {
  return typeof text === 'string' && pattern.test(text);
}
export const RATE_WAIT_MS = 45000;
export function rateLimited(...texts: unknown[]): boolean {
  return texts.some(t => typeof t === 'string' && /\b429\b|too many requests|rate[ _.-]?limit/i.test(t));
}
