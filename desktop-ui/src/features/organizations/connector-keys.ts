import { resolveConnectorKey } from "./connector-policy";
import { rememberKey } from "./policy";
import { readDirectory, updateDirectory } from "./store";

export async function selectConnectorKey(
  connectorId: string,
  organization: string,
  origin: string,
  requiresAuth = false,
) {
  return resolveConnectorKey(
    await readDirectory(),
    { connectorId, org: organization, origin },
    requiresAuth,
  );
}

export function chooseConnectorKey(
  connectorId: string,
  organization: string,
  origin: string,
  id: string,
) {
  return updateDirectory((s) => {
    const choice = resolveConnectorKey(s, { connectorId, org: organization, origin }, true);
    if (choice.kind === "ready" && choice.id === id) return s;
    if (choice.kind !== "choose" || !choice.ids.includes(id))
      throw new Error("The connector account selection has changed.");
    return rememberKey(s, organization, choice.service, id);
  });
}
