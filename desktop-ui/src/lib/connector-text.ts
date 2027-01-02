import registry from "../../connectors/registry.json" with { type: "json" };
import type { Connector } from "./connector-spec.ts";

type Translation = {
  name?: string;
  capabilities?: string[];
  inputFields?: Record<string, string>;
  mediaRoles?: Record<string, string>;
};

const translations = new Map<string, Record<string, Translation>>();
export const builtinConnectors: Connector[] = registry.map(({ translations: texts, ...row }) => {
  translations.set(row.id, texts);
  return row as Connector;
});

export function connectorText(row: Connector, language: string): Connector {
  const text = translations.get(row.id)?.[language];
  if (!text) return row;
  const result = {
    ...row,
    name: text.name ?? row.name,
    capabilities: row.capabilities.map((value, index) => text.capabilities?.[index] ?? value),
  };
  if (row.api && (text.inputFields || text.mediaRoles)) {
    result.api = {
      ...row.api,
      inputFields: row.api.inputFields.map((field) => ({
        ...field,
        label: text.inputFields?.[field.key] ?? field.label,
      })),
      mediaRoles: row.api.mediaRoles.map((role) => ({
        ...role,
        label: text.mediaRoles?.[role.role] ?? role.label,
      })),
    };
  }
  return result;
}
