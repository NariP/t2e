import { visibleIn } from "./orgs.ts";
export type ApiSpec = {
  inputFields?: {
    key: string;
    label: string;
    choices: (string | number | boolean)[];
    models?: string[];
  }[];
  mediaRoles?: { role: string; label: string; kind: string; max: number }[];
  baseUrl: string;
  auth: { type: "none" | "bearer" | "header" | "basic"; name?: string; username?: string };
  kind: "video" | "audio" | "image" | "comfyui" | "text" | "decision";
  defaultModel: string;
  reference?: boolean;
  resources?: { path: string; items: string[]; id: string; name: string; status?: string };
  submit?: unknown;
  poll?: unknown;
  billingConsole?: { url: string; labels: string[]; unit: string };
  balance?: {
    path: string;
    amount: string;
    currency?: string;
    currencyPath?: string;
    items?: string;
    scale?: number;
  } | null;
};
export type Connector = {
  schemaVersion?: number;
  workerSource?: boolean;
  id: string;
  name: string;
  org?: string;
  adapter: string;
  url: string;
  capabilities: string[];
  api?: ApiSpec | null;
};
export const connectorVisible = (connector: Connector, org: string) =>
  !connector.org || visibleIn(connector.org, org);
