import {
  loopbackDeclarations,
  notificationDeclarations,
  resourceDeclarations,
} from "../src-tauri/declarations/services/index.ts";

export const notifications = Object.values(notificationDeclarations);
export const notificationIds = Object.keys(
  notificationDeclarations,
) as (keyof typeof notificationDeclarations)[];
export { notificationDeclarations, resourceDeclarations };
export const resourceServiceIds = Object.values(resourceDeclarations).map((d) => d.id);

export const loopbackServices = Object.values(loopbackDeclarations);
export const loopbackIds = Object.keys(
  loopbackDeclarations,
) as (keyof typeof loopbackDeclarations)[];
export function loopbackService(id?: string) {
  return loopbackServices.find(
    (d) => d.id === id || d.legacyProvider === id || d.inboxService === id,
  );
}
