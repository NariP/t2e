import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { mkdir, open, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
const tokenPattern = /^[a-f0-9]{64}$/;
export function privateOrigin(value) {
  const url = new URL(value);
  if (
    url.protocol !== "https:" ||
    !url.hostname.endsWith(".ts.net") ||
    url.hostname.split(".").length < 4 ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  )
    throw Error("Use the exact HTTPS Tailscale address shown on your Mac.");
  return url.origin;
}
async function post(origin, path, body, token, transport) {
  const headers = { "content-type": "application/json", origin: origin };
  if (token) headers.cookie = `t2e_phone=${token}`;
  const response = await transport(origin + path, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    redirect: "error",
    signal: AbortSignal.timeout(20000),
  });
  if (!response.ok)
    throw Error(
      `Remote request rejected (HTTP ${response.status}). Check device permissions and pairing.`,
    );
  return response;
}
export async function pair(path, address, code, name, transport = fetch) {
  const origin = privateOrigin(address);
  if (!/^[a-f0-9]{12}$/i.test(code) || !name.trim() || name.length > 80)
    throw Error("Enter the five-minute pairing code.");
  const res = await post(origin, "/api/pair", { code: code.toLowerCase(), name }, null, transport);
  const cookie = res.headers.get("set-cookie")?.split(";")[0];
  const token = cookie?.startsWith("t2e_phone=") ? cookie.slice("t2e_phone=".length) : "";
  if (!tokenPattern.test(token) || (await res.json()).paired !== true)
    throw Error("Pairing failed.");
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temp = join(dirname(path), `.t2e-device-${randomUUID()}`);
  try {
    const f = await open(temp, "wx", 0o600);
    try {
      await f.writeFile(JSON.stringify({ origin, token }));
      await f.sync();
    } finally {
      await f.close();
    }
    await rename(temp, path);
  } finally {
    await rm(temp, { force: true });
  }
}
export async function load(path) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const st = await file.stat();
    if (
      !st.isFile() ||
      st.size > 8192 ||
      (st.mode & 0o077) !== 0 ||
      (typeof process.getuid === "function" && process.getuid() !== st.uid)
    )
      throw Error("Use a private device configuration (mode 0600).");
    const cfg = JSON.parse(await file.readFile("utf8"));
    const origin = privateOrigin(cfg.origin);
    if (!tokenPattern.test(cfg.token)) throw Error("Pair this client again.");
    return { origin, token: cfg.token };
  } finally {
    await file.close();
  }
}
export async function call(path, body, transport = fetch) {
  const cfg = await load(path);
  const res = await post(cfg.origin, "/api/command", body, cfg.token, transport);
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const part = await reader.read();
    if (part.done) break;
    total += part.value.byteLength;
    if (total > 4 * 1024 * 1024) {
      await reader.cancel();
      throw Error("Response exceeds limit.");
    }
    chunks.push(part.value);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}
