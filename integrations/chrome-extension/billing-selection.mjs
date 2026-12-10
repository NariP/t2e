export function selectedBalance(href, selection, pages) {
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
  const path = url.pathname.replace(/\/+$/, "");
  const page = (Array.isArray(pages) ? pages : []).find(
    (p) => p.host === url.hostname && p.paths.includes(path),
  );
  if (!page) return null;
  const match =
    /^(?:(USD|EUR|KRW|[$€₩])\s*(-?(?:\d{1,3}(?:,\d{3})+|\d{1,9})(?:\.\d{1,6})?)|(-?(?:\d{1,3}(?:,\d{3})+|\d{1,9})(?:\.\d{1,6})?)\s*(USD|EUR|KRW|[$€₩]))$/u.exec(
      selection.trim(),
    );
  if (!match) return null;
  const value = (match[2] ?? match[3]).replaceAll(",", "");
  if (!/^-?\d{1,9}(?:\.\d{1,6})?$/.test(value)) return null;
  const symbol = match[1] ?? match[4];
  return {
    service: page.service,
    value,
    unit: { $: "USD", "€": "EUR", "₩": "KRW" }[symbol] ?? symbol,
  };
}
