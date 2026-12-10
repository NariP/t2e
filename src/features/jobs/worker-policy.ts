export type Operation = "record" | "browserSite" | "githubAccount";
export type Location = {
  id: string;
  name: string;
  capabilities: { journal: boolean; browser: boolean; github: boolean };
};
const capability = { record: "journal", browserSite: "browser", githubAccount: "github" } as const;
export function locationOptions(locations: Location[], operation: Operation) {
  return locations.filter(
    (location) =>
      location.capabilities[capability[operation]] &&
      (operation !== "browserSite" || location.id === "mac"),
  );
}
export function afterSubmit(location: string, mode: string) {
  return mode === "once" ? "mac" : location;
}
export async function requestToken(
  storage: Pick<Storage, "getItem" | "setItem" | "removeItem">,
  payload: unknown,
) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify(payload)),
  );
  const hash = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
  const key = `t2e.pending.worker.${hash}`;
  const id = storage.getItem(key) ?? crypto.randomUUID();
  storage.setItem(key, id);
  return {
    id,
    accepted() {
      if (storage.getItem(key) === id) storage.removeItem(key);
    },
  };
}
