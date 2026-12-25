import { resolveConnectorKey } from "./connector-policy";
import { readDirectory } from "./store";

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
