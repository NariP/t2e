export function selectedBalance(href, selection) {
  let url;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port ||
    typeof selection !== "string" ||
    selection.length > 40
  )
    return null;
  const openai =
    url.hostname === "platform.openai.com" &&
    /^\/settings\/organization\/billing(?:\/overview)?\/?$/.test(url.pathname);
  const anthropic =
    ["console.anthropic.com", "platform.claude.com"].includes(url.hostname) &&
    /^\/settings\/billing\/?$/.test(url.pathname);
  if (!openai && !anthropic) return null;
  const match =
    /^(?:(USD|EUR|KRW|[$€₩])\s*(-?(?:\d{1,3}(?:,\d{3})+|\d{1,9})(?:\.\d{1,6})?)|(-?(?:\d{1,3}(?:,\d{3})+|\d{1,9})(?:\.\d{1,6})?)\s*(USD|EUR|KRW|[$€₩]))$/u.exec(
      selection.trim(),
    );
  if (!match) return null;
  const value = (match[2] ?? match[3]).replaceAll(",", "");
  if (!/^-?\d{1,9}(?:\.\d{1,6})?$/.test(value)) return null;
  const symbol = match[1] ?? match[4];
  return {
    service: openai ? "OpenAI" : "Anthropic",
    value,
    unit: { $: "USD", "€": "EUR", "₩": "KRW" }[symbol] ?? symbol,
  };
}
