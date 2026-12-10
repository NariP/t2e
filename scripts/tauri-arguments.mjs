import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";

function parameters(source) {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (c === ")" && depth === 0) {
      parts.push(source.slice(start, i));
      break;
    }
    if (c === "," && depth === 0) {
      parts.push(source.slice(start, i));
      start = i + 1;
      continue;
    }
    if ("<([{".includes(c)) depth++;
    if (">)]}".includes(c)) depth--;
  }
  return parts;
}
export async function argumentContracts() {
  const result = new Map();
  const root = "src-tauri/src";
  const files = (await readdir(root, { recursive: true })).filter((p) => p.endsWith(".rs"));
  for (const file of files) {
    const src = await readFile(join(root, file), "utf8");
    for (const m of src.matchAll(
      /#\[tauri::command(?:\(([^\]]*)\))?\]\s*(?:#\[[^\]]*\]\s*)*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?fn\s+(\w+)\s*(?:<[^>]*>)?\s*\(/g,
    )) {
      const keys = [];
      for (const p of parameters(src.slice(m.index + m[0].length))) {
        const key = p.trim().match(/^(\w+)\s*:\s*(.+)$/s);
        if (
          !key ||
          /\b(?:Option|State|AppHandle|Window|WebviewWindow|Webview|Request<'_)\b/.test(key[2])
        )
          continue;
        keys.push(
          m[1]?.includes("snake_case")
            ? key[1]
            : key[1].replace(/_([a-z])/g, (_, v) => v.toUpperCase()),
        );
      }
      result.set(m[2], keys);
    }
  }
  return result;
}
