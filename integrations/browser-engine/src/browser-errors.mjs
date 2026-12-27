import { ValueError } from "./runtime.mjs";

const CATEGORIES = [
  [
    /Another debugger|already attached/i,
    "debugger_busy",
    "This tab already has a debugger. Reuse the existing connection.",
  ],
  [
    /Unknown CDP session|Session closed|Target closed|not attached|No session/i,
    "stale_target",
    "The previous debugger session ended. Check the connection to the same tab.",
  ],
  [
    /Created tab target is not available/i,
    "target_pending",
    "The tab exists but is not ready. Find it in the tab list and reuse it.",
  ],
  [
    /Execution context was destroyed|Cannot find context/i,
    "document_changed",
    "Navigation invalidated the previous page. Read the same tab again.",
  ],
  [
    /net::ERR_[A-Z_]+/i,
    "navigation_failed",
    "Navigation failed. Check the current URL and loading state.",
  ],
  [
    /Timeout|timed out/i,
    "page_timeout",
    "The page timed out. If a read failed, check the same tab or use an authorized reload.",
  ],
  [
    /Unsupported browser|wasn.t found|not supported/i,
    "unsupported_command",
    "The extension does not support this browser command.",
  ],
];

export function safeBrowserError(error) {
  if (error instanceof ValueError) return String(error.message).slice(0, 500);
  const text = String(error?.message ?? error);
  const method = text.match(/(?:Protocol error \()?([A-Z][A-Za-z]+\.[A-Za-z]+)(?:\)|:)/);
  const operation = method ? method[1] : error?.name || error?.constructor?.name || "Error";
  for (const [pattern, code, message] of CATEGORIES) {
    if (pattern.test(text))
      return `${code} (${operation}): ${message} Do not repeat a change until you verify the outcome.`;
  }
  return `browser_operation_failed (${operation}): The browser command failed. Check the page and connection separately. Do not repeat changes.`;
}
