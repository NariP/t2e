import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname } from "node:path";
import { childNetworkEnv } from "../fixtures/network-guard.mjs";
import { gitEnv } from "./git.mjs";

export const TEST_TIME_ZONE = "Asia/Seoul";

export const cleanPath = [dirname(process.execPath), "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(
  delimiter,
);

export function isolatedEnv({ home, extra = {} } = {}) {
  if (home) mkdirSync(home, { recursive: true });
  const kept = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => name.startsWith("T2E_") && !name.startsWith("T2E_NETWORK_GUARD"),
    ),
  );
  return {
    PATH: cleanPath,
    ...(home ? { HOME: home } : {}),
    TMPDIR: tmpdir(),
    LANG: "en_US.UTF-8",
    TZ: TEST_TIME_ZONE,
    ...gitEnv,
    ...kept,
    ...childNetworkEnv(),
    ...extra,
  };
}
