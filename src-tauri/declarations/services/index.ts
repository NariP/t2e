import weather from "./open-meteo.json" with { type: "json" };

import notion from "./notion.json" with { type: "json" };
import figma from "./figma.json" with { type: "json" };

export const notificationDeclarations = { notion, figma };
export const services = [weather];
