import { useDisplayLanguage } from "@/features/organizations/language";
import { useMemo } from "react";
import type { Connector } from "./connector-spec";
import { builtinConnectors, connectorText } from "./connector-text";

export function useConnectorCatalog(rows: Connector[] = builtinConnectors) {
  const language = useDisplayLanguage();
  return useMemo(() => rows.map((row) => connectorText(row, language)), [rows, language]);
}
