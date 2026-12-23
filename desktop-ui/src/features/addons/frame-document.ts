import type { Document } from "../artifacts/author";

export type AddonView = Extract<Document, { type: "list" | "table" | "simulator" }>;
export type SimulatorView = Extract<AddonView, { type: "simulator" }>;
export type StaticView = Exclude<AddonView, SimulatorView>;
export const isAddonView = (value: unknown): value is AddonView => {
  const v = value as AddonView | null;
  if (!v || typeof v !== "object") return false;
  if (v.type === "list")
    return Array.isArray(v.items) && v.items.every((i) => typeof i === "string");
  if (v.type === "table")
    return (
      Array.isArray(v.columns) &&
      v.columns.every((c) => typeof c === "string") &&
      Array.isArray(v.rows) &&
      v.rows.every((r) => Array.isArray(r) && r.every((c) => typeof c === "string"))
    );
  if (v.type === "simulator")
    return (
      typeof v.label === "string" &&
      [v.min, v.max, v.initial].every(Number.isFinite) &&
      Array.isArray(v.values) &&
      v.values.every(Number.isFinite)
    );
  return false;
};

const escapeHtml = (text: string) =>
  text.replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c,
  );

function body(view: StaticView) {
  if (view.type === "list")
    return `<ul>${view.items.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul>`;
  return `<table><thead><tr>${view.columns
    .map((c) => `<th scope="col">${escapeHtml(c)}</th>`)
    .join("")}</tr></thead><tbody>${view.rows
    .map((row) => `<tr>${row.map((cell) => `<td>${escapeHtml(cell)}</td>`).join("")}</tr>`)
    .join("")}</tbody></table>`;
}

export function addonDocument(view: StaticView, title: string, nonce: string) {
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; script-src 'nonce-${nonce}'"><title>${escapeHtml(title)}</title><style>:root{color-scheme:light dark;font:13px system-ui,sans-serif}body{margin:8px}table{border-collapse:collapse;width:100%}th,td{border-bottom:1px solid currentColor;padding:4px 6px;text-align:left}</style></head><body>${body(view)}</body></html>`;
}
