import type { Connector } from "./ipc.generated";
import { visibleIn } from "./orgs.ts";
export type { Connector, ApiSpec } from "./ipc.generated";
export const connectorVisible = (connector: Connector, org: string) =>
  !connector.org || visibleIn(connector.org, org);
