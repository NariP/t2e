import type { Document } from "../artifacts/author";

export type AddonView = Extract<Document, { type: "list" | "table" | "simulator" }>;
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

function body(view: AddonView) {
  if (view.type === "list")
    return `<ul>${view.items.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul>`;
  if (view.type === "table")
    return `<table><thead><tr>${view.columns
      .map((c) => `<th scope="col">${escapeHtml(c)}</th>`)
      .join("")}</tr></thead><tbody>${view.rows
      .map((row) => `<tr>${row.map((cell) => `<td>${escapeHtml(cell)}</td>`).join("")}</tr>`)
      .join("")}</tbody></table>`;
  const { min, max } = view;
  const initial = Math.min(max, Math.max(min, view.initial));
  return `<label>${escapeHtml(view.label)} <input id="level" type="range" min="${min}" max="${max}" value="${initial}"></label> <output id="value">${initial}</output><svg id="graph" viewBox="0 0 100 40" role="img" aria-label="${escapeHtml(view.label)}"><polyline id="line" fill="none" stroke="currentColor" stroke-width="1.5" points=""></polyline></svg>`;
}

function simulatorScript(view: AddonView) {
  if (view.type !== "simulator") return "";
  const data = JSON.stringify({ values: view.values, max: view.max || 1 }).replace(/</g, "\\u003c");
  return `const data=${data};const input=document.getElementById("level");const out=document.getElementById("value");const line=document.getElementById("line");function draw(){const level=Number(input.value);out.textContent=String(level);const top=Math.max(1,...data.values)*data.max;line.setAttribute("points",data.values.map((v,i)=>[(i*100)/Math.max(1,data.values.length-1),40-(v*level*40)/top].map((n)=>n.toFixed(2)).join(",")).join(" "));}input.addEventListener("input",draw);draw();`;
}

export function addonDocument(view: AddonView, title: string, nonce: string) {
  const script = simulatorScript(view);
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; script-src 'nonce-${nonce}'"><title>${escapeHtml(title)}</title><style>:root{color-scheme:light dark;font:13px system-ui,sans-serif}body{margin:8px}table{border-collapse:collapse;width:100%}th,td{border-bottom:1px solid currentColor;padding:4px 6px;text-align:left}svg{display:block;width:100%;height:80px}</style></head><body>${body(view)}${script ? `<script nonce="${nonce}">${script}</script>` : ""}</body></html>`;
}
