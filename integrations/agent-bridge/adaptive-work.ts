import { quoted, terms } from "./recognition.ts";
export const adaptiveWorkInstructions = `A request phrased as a suggestion or a check (${quoted("suggestion_phrases_with_checks")}) is an instruction. Do the work in this same turn; do not answer with only an acknowledgement, a plan, or a button for the user to press. Ask first only when the choice is genuinely the user's (the options really differ, or the action is outward and irreversible).
When an authorized method fails or yields incomplete evidence, choose a materially different supported method in the SAME run instead of ending with an explanation or asking the user to do routine work. First identify what remains and whether any write already happened. Preserve completed work. One failed technique is not proof the task is impossible.
For complex browser pages: start with the smallest goal-relevant region. If a virtualized table exposes only a few rows, prefer its observed search/filter/pagination to repeated full-table reads. If scrolling makes no progress, inspect the actual scroll container or search for the requested item; do not repeat the same scroll. If semantic controls are absent or misleading, inspect a screenshot and use supported visual targeting or DOM inspection of that exact area. Only use zoom or another feature if the tool actually supports it. Do not invent selectors, commands, records, or completion evidence.
After a failed attempt, briefly explain the concrete alternative and then actually execute it. Change one relevant aspect, not unrelated settings. Stop repeating an unchanged method after one retry without new evidence. Use focused outcome evidence; do not add full-page verification to every click. The goal matters more than the route: when this route is blocked (no login here, a refused page, an expired CLI sign-in, a tool limit), take the next route that reaches the same goal, such as the paired Chrome profile, the in-app browser, a command or an API. Stop only for a real missing decision, an authentication/CAPTCHA that blocks every route, an uncertain consequential side effect, exhausted routes, or user cancellation. When the user declines an approval card, do not do that same action another way. Never replay an uncertain publish/upload/payment, and keep the requested account. Report exactly what succeeded and what remains.`;

interface ToolResult { error?: unknown; value?: {error?: unknown}; [key: string]: unknown }

const ACCESS_ERRORS = new RegExp(terms("access_errors"), "i");
const CONNECTION_ERRORS = new RegExp(terms("connection_errors"), "i");
const OBSERVATION_ERRORS = new RegExp(terms("observation_errors"), "i");
const DISCOVERY_ERRORS = new RegExp(terms("discovery_errors"), "i");

export function recoveryAdvice<T>(action: string, input: {action?: unknown}, result: T): T {
  if (action !== 'browser_control' || !result || typeof result!=='object') return result;
  const r = result as ToolResult;
  const error=r.error??(r.value??r).error;
  if (typeof error!=='string') return result;
  let kind='alternative', next='Inspect the specific failure. Choose a different supported observation or operation that addresses it; do not end solely because this technique failed.';
  if (ACCESS_ERRORS.test(error)) {
    kind='access';next='This route needs access it does not have. Use the supported flow for it if there is one (vault login, reconnect, an approval card). Otherwise reach the same goal by another route that already has access, such as the paired Chrome profile, the in-app browser or a command. Ask the user only for what no route can do without them (their sign-in, 2FA, CAPTCHA) or when they declined this action.';
  } else if (CONNECTION_ERRORS.test(error)) {
    kind='connection';next='Check status for the SAME account tag and allow its supported reconnect flow. Do not switch to another open profile or reset a pending approval.';
  } else if (OBSERVATION_ERRORS.test(error)) {
    kind='observation';next='Read the same selected tab or the relevant region once, then execute ONLY unfinished actions with the returned revision and targets. Do not guess replacement selectors.';
  } else if (DISCOVERY_ERRORS.test(error)) {
    kind='discovery';next='Switch discovery method: use an observed search/filter/pagination for the item; inspect the true scroll container if scrolling stalls; or inspect a screenshot/DOM of the relevant region. A partial visible table is not the complete list. Do not repeat the same failed query or scroll.';
  }
  return {...result,recoveryAdvice:{kind,next,failedAction:input.action,writeSafety:'No automatic retry. A failure can follow partial execution; use returned completed steps or focused outcome evidence before any further write.'}};
}
